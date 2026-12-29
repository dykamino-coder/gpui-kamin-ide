//! At most two disk reads per root. Keep one pending retry per path.
//! One read serves every clean tab of that path, in whichever session it is.
use crate::editor_file::{Document, Revision};
use crate::state::{
    editor_names::Place, editor_tab::EditorTab, input_value::set_editor_value_emit, model::RootView,
};
use gpui::{Context, EntityId, Window};
use gpui_component::input::Rope;
use ropey::extra::esoterica::ropes_are_instances;
use std::collections::{HashSet, VecDeque};

#[derive(Default)]
pub(crate) struct Reloads {
    busy: HashSet<String>,
    ready: VecDeque<Reply>,
}

struct Request {
    path: String,
    targets: Vec<Target>,
}

/// A tab as it was when the read began. A later edit makes it ineligible.
struct Target {
    revision: (EntityId, u64),
    base: Option<Revision>,
    snapshot: Rope,
    changed: bool,
}

struct Reply {
    request: Request,
    result: std::io::Result<Option<Document>>,
}

impl Reloads {
    pub(crate) fn reading(&self, path: &str) -> bool {
        self.busy.contains(path)
    }
}

impl Request {
    fn read(mut self) -> Reply {
        let result = crate::editor_file::read(&self.path).map(|doc| {
            for target in &mut self.targets {
                // A preview has no writable revision. Compare the visible text
                // on this worker, including the truncation marker.
                target.changed = doc.base != target.base
                    || (doc.base.is_none() && target.snapshot != doc.text.as_str());
            }
            self.targets.iter().any(|t| t.changed).then_some(doc)
        });
        Reply {
            request: self,
            result,
        }
    }
}

impl Target {
    fn new(tab: &EditorTab, cx: &gpui::App) -> Self {
        Self {
            revision: tab.revision(),
            base: tab.base,
            snapshot: tab.input.read(cx).text().clone(),
            changed: false,
        }
    }

    fn current(&self, path: &str, tab: &EditorTab, cx: &gpui::App) -> bool {
        !tab.dirty
            && tab.path == path
            && tab.revision() == self.revision
            && tab.base == self.base
            && ropes_are_instances(&self.snapshot, tab.input.read(cx).text())
    }
}

impl RootView {
    /// One more frame, asked for while this one is drawn: GPUI drops a
    /// `notify` made before the drawing ends.
    pub(super) fn request_frame(&self, window: &mut Window, cx: &mut Context<Self>) {
        cx.defer_in(window, |_, _, cx| cx.notify());
    }

    pub(crate) fn frame_editor_reload(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.saving_for_quit.is_some() || self.pending_quit {
            return;
        }
        if let Some(reply) = self.ed.reloads.ready.pop_front() {
            self.ed.reloads.busy.remove(&reply.request.path);
            self.apply_reload(reply, window, cx);
            if !self.ed.reloads.ready.is_empty() {
                self.request_frame(window, cx);
            }
        }

        let ed = &mut self.ed;
        while ed.reloads.busy.len() < 2 && !ed.pending_reload.is_empty() {
            let Some(i) = ed
                .pending_reload
                .iter()
                .position(|p| !ed.reloads.busy.contains(p))
            else {
                break;
            };
            let key = ed.pending_reload.remove(i);
            let clean = ed.all_tabs().filter(|t| !t.dirty && t.path == key);
            let targets: Vec<_> = clean.map(|t| Target::new(t, cx)).collect();
            if targets.is_empty() {
                continue;
            }
            let request = Request {
                path: key.clone(),
                targets,
            };
            ed.reloads.busy.insert(key);
            let task = cx
                .background_executor()
                .spawn(async move { request.read() });
            cx.spawn(async move |this, cx| {
                let reply = task.await;
                let _ = this.update(cx, |view, cx| {
                    if let Err(err) = &reply.result {
                        view.push_syslog(
                            "error",
                            "editor",
                            &format!("Failed to reload {}: {err}", reply.request.path),
                        );
                    }
                    view.ed.reloads.ready.push_back(reply);
                    cx.notify();
                });
            })
            .detach();
        }
    }

    fn apply_reload(&mut self, reply: Reply, window: &mut Window, cx: &mut Context<Self>) {
        let ed = &mut self.ed;
        let Request { path, targets } = reply.request;
        if ed.pending_reload.contains(&path) {
            return;
        }
        let others = ed.editor_tabs_stash.values_mut().flat_map(|(tabs, _)| tabs);
        for tab in ed.editor_tabs.iter_mut().chain(others) {
            let Some(target) = targets.iter().find(|t| t.current(&path, tab, cx)) else {
                continue;
            };
            let doc = match &reply.result {
                Ok(doc) => doc,
                Err(err) => {
                    tab.reload_error = Some(crate::disk_error::reason(err));
                    continue;
                }
            };
            tab.reload_error = None;
            // The errors of an inactive session go when it is activated.
            ed.editor_errors.remove(&path);
            let Some(doc) = doc.as_ref().filter(|_| target.changed) else {
                continue;
            };
            tab.base = doc.base;
            tab.place = Place::new(&path, doc.real.clone());
            tab.eol = if doc.text.contains("\r\n") {
                "CRLF"
            } else {
                "LF"
            };
            ed.reload_suppress.insert(tab.input.entity_id());
            set_editor_value_emit(&tab.input, doc.text.clone(), window, cx);
        }
    }
}
