//! Relink existing inputs only after the explorer reports a successful move.
use super::model::RootView;
use crate::{
    editor_lsp::HostLsp,
    file_names::editor_lang,
    host_link::{self, ShellEvent},
};
use gpui::Context;
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    path::Path,
    rc::Rc,
    sync::Arc,
};

struct Move<'a> {
    from: &'a Path,
    to: &'a Path,
}

impl Move<'_> {
    fn destination(&self, path: &str) -> Option<String> {
        let mut rest = Path::new(path).components();
        for parent in self.from.components() {
            let child = rest.next()?;
            if child != parent
                && !(cfg!(windows) && child.as_os_str().eq_ignore_ascii_case(parent.as_os_str()))
            {
                return None;
            }
        }
        let tail = rest.as_path();
        let moved = if tail.as_os_str().is_empty() {
            self.to.to_path_buf()
        } else {
            self.to.join(tail)
        };
        Some(moved.display().to_string())
    }

    fn update(&self, path: &mut String) -> bool {
        let Some(new) = self.destination(path) else {
            return false;
        };
        *path = new;
        true
    }
}

// Only two paths in the same session can collapse into one recovery entry.
#[derive(Default)]
struct Paths {
    destinations: HashSet<String>,
    existing: HashSet<String>,
}

impl Paths {
    fn add(&mut self, change: &Move<'_>, path: &str) {
        #[cfg(windows)]
        let key = crate::file_names::norm_path;
        #[cfg(not(windows))]
        let key = str::to_owned;
        if let Some(new) = change.destination(path) {
            self.destinations.insert(key(&new));
        } else {
            self.existing.insert(key(path));
        }
    }
}

impl RootView {
    fn move_conflicts(&self, change: &Move<'_>) -> BTreeSet<String> {
        let ed = &self.ed;
        let owners = &ed.owners;
        let mut sessions: HashMap<&str, Paths> = HashMap::new();
        let active = ed.editor_tabs_session.as_deref().unwrap_or_default();
        for t in &ed.editor_tabs {
            sessions.entry(active).or_default().add(change, &t.path);
        }
        for (id, (tabs, _)) in &ed.editor_tabs_stash {
            for t in tabs {
                sessions.entry(id).or_default().add(change, &t.path);
            }
        }
        for request in &owners.pending {
            sessions
                .entry(&request.owner)
                .or_default()
                .add(change, &request.entry.path);
        }
        for (id, sheet) in &owners.journal.books {
            if owners.loaded.contains(id) || id == active || ed.editor_tabs_stash.contains_key(id) {
                continue;
            }
            for entry in &sheet.tabs {
                sessions.entry(id).or_default().add(change, &entry.path);
            }
        }
        sessions
            .into_iter()
            .filter(|(_, p)| !p.existing.is_disjoint(&p.destinations))
            .map(|(id, _)| id.to_owned())
            .collect()
    }

    pub(super) fn relink_editors(&mut self, from: &str, to: &str, cx: &mut Context<Self>) {
        let change = Move {
            from: Path::new(from),
            to: Path::new(to),
        };
        let blocked = self.move_conflicts(&change);
        if !blocked.is_empty() {
            let names = blocked
                .iter()
                .map(|id| {
                    self.sessions
                        .as_ref()
                        .and_then(|snap| snap.sessions.iter().find(|s| &s.id == id))
                        .map(|s| s.name.as_str())
                        .filter(|name| !name.is_empty())
                        .unwrap_or(id.as_str())
                })
                .collect::<Vec<_>>()
                .join(", ");
            let message = format!(
                "Moved to {to}. A tab already uses that path in {names}. Tabs and edits there kept their original paths."
            );
            let _ = self
                .tx
                .try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
                    id: "editor-move-conflict".into(),
                    severity: "warning".into(),
                    title: None,
                    message,
                    actions: vec![],
                    duration_ms: None,
                    sticky: true,
                }));
        }
        let ed = &mut self.ed;
        let owners = &mut ed.owners;
        let active = ed.editor_tabs_session.as_deref().unwrap_or_default();
        let mut changed = false;
        let mut reread = Vec::new();
        let others = ed
            .editor_tabs_stash
            .iter_mut()
            .flat_map(|(id, (tabs, _))| tabs.iter_mut().map(move |t| (id.as_str(), t)));
        for (id, tab) in ed.editor_tabs.iter_mut().map(|t| (active, t)).chain(others) {
            if blocked.contains(id) {
                continue;
            }
            let Some(new) = change.destination(&tab.path) else {
                continue;
            };
            // A read of the old name is dropped, and its error is about that name.
            let failed = tab.reload_error.take().is_some();
            if !tab.dirty && (failed || ed.reloads.reading(&tab.path)) {
                reread.push(new.clone());
            }
            tab.path = new;
            tab.edit_revision += 1;
            changed = true;
            let lang = editor_lang(&tab.path);
            let lsp = Rc::new(HostLsp::new(
                &tab.path,
                &tab.document_owner,
                owners.sender.clone(),
            ));
            tab.input.update(cx, |input, cx| {
                input.set_highlighter(lang, cx);
                input.lsp_mut().hover_provider = Some(lsp.clone());
                input.lsp_mut().definition_provider = Some(lsp.clone());
            });
            tab.minimap
                .update(cx, |input, cx| input.set_highlighter(lang, cx));
        }
        for request in &mut owners.pending {
            if !blocked.contains(&request.owner) && change.update(&mut request.entry.path) {
                changed = true;
                if request.entry.draft.is_none() {
                    // Keep the insertion ticket, retire the old reader.
                    owners.serial += 1;
                    request.read_id = owners.serial;
                    request.reply = None;
                    host_link::request_read_file(
                        self.tx.clone(),
                        request.entry.path.clone(),
                        request.read_id,
                    );
                }
            }
        }
        for (id, sheet) in &mut owners.journal.books {
            if blocked.contains(id) {
                continue;
            }
            if sheet
                .tabs
                .iter()
                .any(|entry| change.destination(&entry.path).is_some())
            {
                changed = true;
                let sheet = Arc::make_mut(sheet);
                for entry in &mut sheet.tabs {
                    change.update(&mut entry.path);
                }
                if let Some(path) = &mut sheet.active {
                    change.update(path);
                }
            }
        }
        for path in &mut owners.journal.legacy {
            change.update(path);
        }
        // A name no tab uses any more is skipped when its turn comes.
        reread.extend(
            ed.pending_reload
                .iter()
                .filter_map(|p| change.destination(p)),
        );
        for path in reread {
            if !ed.pending_reload.contains(&path) {
                ed.pending_reload.push(path);
            }
        }
        if !blocked.contains(active) {
            for (path, _, _) in &mut ed.pending_goto {
                change.update(path);
            }
            ed.editor_errors.retain(|old, _| {
                let Some(new) = change.destination(old) else {
                    return true;
                };
                if !ed.pending_reload.contains(&new) {
                    ed.pending_reload.push(new);
                }
                false
            });
        }
        // Session activation already reloads every clean stashed tab.
        for (id, errors) in &mut owners.errors {
            if !blocked.contains(id) {
                errors.retain(|old, _| change.destination(old).is_none());
            }
        }
        if changed {
            self.checkpoint(cx);
            cx.notify();
        }
    }
}
