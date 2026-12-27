//! At most two disk reads per root. Keep one pending retry per path.
use crate::editor_file::{Document, Revision};
use crate::state::{editor_tab::EditorTab, input_value::set_editor_value_emit, model::RootView};
use gpui::{Context, EntityId, Window};
use gpui_component::input::Rope;
use ropey::extra::esoterica::ropes_are_instances;
use std::collections::{HashSet, VecDeque};

#[derive(Default)]
pub(crate) struct Reloads {
    pub(crate) generation: u64,
    busy: HashSet<String>,
    ready: VecDeque<Reply>,
}

struct Request {
    generation: u64,
    owner: Option<String>,
    path: String,
    revision: (EntityId, u64),
    base: Option<Revision>,
    snapshot: Rope,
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
    fn read(self) -> Reply {
        let result = crate::editor_file::read(&self.path).map(|doc| {
            // A preview has no writable revision. Compare the visible text
            // on this worker, including the truncation marker.
            let unchanged =
                doc.base == self.base && (doc.base.is_some() || self.snapshot == doc.text.as_str());
            (!unchanged).then_some(doc)
        });
        Reply {
            request: self,
            result,
        }
    }

    fn current(&self, tab: &EditorTab, cx: &gpui::App) -> bool {
        !tab.dirty
            && tab.path == self.path
            && tab.revision() == self.revision
            && tab.base == self.base
            && ropes_are_instances(&self.snapshot, tab.input.read(cx).text())
    }
}

impl RootView {
    pub(crate) fn frame_editor_reload(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.saving_for_quit.is_some() || self.pending_quit {
            return;
        }
        if let Some(reply) = self.ed.reloads.ready.pop_front() {
            self.ed.reloads.busy.remove(&reply.request.path);
            self.apply_reload(reply, window, cx);
            if !self.ed.reloads.ready.is_empty() {
                cx.notify();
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
            let Some(tab) = ed.editor_tabs.iter().find(|t| !t.dirty && t.path == key) else {
                continue;
            };
            let request = Request {
                generation: ed.reloads.generation,
                owner: ed.editor_tabs_session.clone(),
                path: tab.path.clone(),
                revision: tab.revision(),
                base: tab.base,
                snapshot: tab.input.read(cx).text().clone(),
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
                    if view.ed.reloads.ready.len() == 1 {
                        cx.notify();
                    }
                });
            })
            .detach();
        }
    }

    fn apply_reload(&mut self, reply: Reply, window: &mut Window, cx: &mut Context<Self>) {
        let ed = &mut self.ed;
        let req = reply.request;
        if req.generation != ed.reloads.generation
            || req.owner != ed.editor_tabs_session
            || ed.pending_reload.iter().any(|p| p == &req.path)
        {
            return;
        }
        let Some(tab) = ed.editor_tabs.iter_mut().find(|t| req.current(t, cx)) else {
            return;
        };
        let doc = match reply.result {
            Ok(doc) => doc,
            Err(err) => {
                tab.reload_error = Some(crate::disk_error::reason(&err));
                return;
            }
        };
        tab.reload_error = None;
        ed.editor_errors.remove(&tab.path);
        if let Some(doc) = doc {
            tab.base = doc.base;
            tab.eol = if doc.text.contains("\r\n") {
                "CRLF"
            } else {
                "LF"
            };
            ed.reload_suppress.insert(tab.input.entity_id());
            set_editor_value_emit(&tab.input, doc.text, window, cx);
        }
    }
}
