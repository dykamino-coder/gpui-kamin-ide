//! One file has one editor in a session, whatever name it is asked for by.
//! Letter case and separators are compared at once. Links are followed away from
//! the UI thread: a name on a network share can take seconds.
use super::{
    editor_owners::Open, editor_tab::EditorTab, model::RootView, model_editor::EditorState,
};
use crate::{
    editor_file::{Document, real_name},
    file_names::same_path,
};
use gpui::Context;
use std::path::PathBuf;

/// Where `path` led when its links were last followed.
#[derive(Default)]
pub(crate) struct Place {
    path: String,
    real: Option<PathBuf>,
}

impl Place {
    pub(super) fn new(path: &str, real: Option<PathBuf>) -> Self {
        Self {
            path: path.into(),
            real,
        }
    }
}

impl EditorTab {
    /// A moved tab has a new path, and its old place says nothing about it.
    fn followed(&self) -> bool {
        self.place.path == self.path
    }

    fn leads_to(&self, real: Option<&PathBuf>) -> bool {
        real.is_some() && self.followed() && self.place.real.as_ref() == real
    }
}

impl EditorState {
    /// The spelling under which the session has this file open or on its way.
    pub(super) fn known_name(&self, owner: &str, path: &str) -> Option<String> {
        let tabs = if self.editor_tabs_session.as_deref().unwrap_or_default() == owner {
            Some(&self.editor_tabs)
        } else {
            self.editor_tabs_stash.get(owner).map(|(tabs, _)| tabs)
        };
        let waiting = self.owners.pending.iter().filter(|r| r.owner == owner);
        tabs.into_iter()
            .flatten()
            .map(|t| &t.path)
            .chain(waiting.map(|r| &r.entry.path))
            .filter(|known| same_path(known, path))
            // Two restored drafts may differ only in case. Take the one asked for.
            .min_by_key(|known| *known != path)
            .cloned()
    }
}

impl RootView {
    /// Learn where the tabs lead that were not read from the disk: restored drafts
    /// and moved files.
    pub(super) fn follow_tabs(&mut self, cx: &mut Context<Self>) {
        let mut paths = vec![];
        for tab in self.ed.editor_tabs.iter_mut().filter(|t| !t.followed()) {
            tab.place = Place::new(&tab.path, None);
            paths.push(tab.path.clone());
        }
        for path in paths {
            self.follow(path, None, cx);
        }
    }

    /// A file that was read may be open under another name. The request then waits
    /// until that tab is known to lead here still, and takes its name.
    pub(super) fn settle_name(
        &mut self,
        mut request: Open,
        cx: &mut Context<Self>,
    ) -> Option<Open> {
        let tabs = &self.ed.editor_tabs;
        if request.restore || tabs.iter().any(|t| t.path == request.entry.path) {
            return Some(request);
        }
        let Some(Ok(doc)) = &request.reply else {
            return Some(request);
        };
        let Some(twin) = tabs.iter().find(|t| t.leads_to(doc.real.as_ref())) else {
            return Some(request);
        };
        let path = twin.path.clone();
        let doc = request.reply.take()?.ok()?;
        let id = request.read_id;
        self.ed.owners.pending.push(request);
        self.follow(path, Some((id, doc)), cx);
        None
    }

    fn follow(&self, path: String, waiting: Option<(u64, Document)>, cx: &mut Context<Self>) {
        let asked = path.clone();
        let real = cx
            .background_executor()
            .spawn(async move { real_name(asked) });
        cx.spawn(async move |this, cx| {
            let real = real.await;
            let _ = this.update(cx, |this, cx| {
                let mut same = false;
                if let Some(tab) = this.ed.editor_tabs.iter_mut().find(|t| t.path == path) {
                    same = waiting.as_ref().is_some_and(|(_, d)| d.real == real);
                    tab.place = Place::new(&path, real);
                }
                let Some((id, doc)) = waiting else {
                    return;
                };
                let owners = &mut this.ed.owners;
                if same && let Some(r) = owners.pending.iter_mut().find(|r| r.read_id == id) {
                    r.entry.path = path;
                }
                owners.complete(id, Ok(doc));
                cx.notify();
            });
        })
        .detach();
    }
}

#[cfg(test)]
mod tests;
