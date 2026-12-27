//! Relink existing inputs only after the explorer reports a successful move.
use super::model::RootView;
use crate::{
    editor_lsp::HostLsp,
    file_names::editor_lang,
    host_link::{self, ShellEvent},
};
use gpui::Context;
use std::{path::Path, rc::Rc, sync::Arc};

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

impl RootView {
    pub(super) fn relink_editors(&mut self, from: &str, to: &str, cx: &mut Context<Self>) {
        let change = Move {
            from: Path::new(from),
            to: Path::new(to),
        };
        let ed = &mut self.ed;
        let owners = &mut ed.owners;
        // Never collapse two independent recovery entries into a single tab.
        let occupied =
            |path: &str| Path::new(path).starts_with(to) && change.destination(path).is_none();
        let collision = ed
            .editor_tabs
            .iter()
            .chain(ed.editor_tabs_stash.values().flat_map(|(tabs, _)| tabs))
            .any(|t| occupied(&t.path))
            || owners.pending.iter().any(|req| occupied(&req.entry.path))
            || owners
                .journal
                .books
                .values()
                .any(|sheet| sheet.tabs.iter().any(|entry| occupied(&entry.path)));
        if collision {
            let message = format!(
                "Moved to {to}. Another tab already uses that path. Your tabs and edits still have their original paths."
            );
            let _ = self.tx.try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
                id: "editor-move-conflict".into(),
                severity: "warning".into(),
                title: None,
                message,
                actions: vec![],
                duration_ms: None,
                sticky: true,
            }));
            return;
        }
        let mut changed = false;
        let mut closed = Vec::new();
        let others = ed.editor_tabs_stash.values_mut().flat_map(|(tabs, _)| tabs);
        for tab in ed.editor_tabs.iter_mut().chain(others) {
            let Some(new) = change.destination(&tab.path) else {
                continue;
            };
            closed.push(std::mem::replace(&mut tab.path, new));
            tab.edit_revision += 1;
            changed = true;
            let lang = editor_lang(&tab.path);
            let lsp = Rc::new(HostLsp::new(&tab.path, lang));
            tab.input.update(cx, |input, cx| {
                input.set_highlighter(lang, cx);
                input.lsp_mut().hover_provider = Some(lsp.clone());
                input.lsp_mut().definition_provider = Some(lsp.clone());
                if host_link::client().is_some() {
                    lsp.open(&input.text().to_string());
                }
            });
            tab.minimap
                .update(cx, |input, cx| input.set_highlighter(lang, cx));
        }
        if !closed.is_empty() && host_link::client().is_some() {
            HostLsp::close(closed);
        }
        for request in &mut owners.pending {
            if change.update(&mut request.entry.path) {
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
        for sheet in owners.journal.books.values_mut() {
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
        for path in &mut ed.pending_reload {
            change.update(path);
        }
        for (path, _, _) in &mut ed.pending_goto {
            change.update(path);
        }
        for errors in owners
            .errors
            .values_mut()
            .chain(std::iter::once(&mut ed.editor_errors))
        {
            let moved = errors
                .keys()
                .filter_map(|old| Some((old.clone(), change.destination(old)?)))
                .collect::<Vec<_>>();
            for (old, new) in moved {
                if let Some(error) = errors.remove(&old) {
                    errors.insert(new, error);
                }
            }
        }
        if changed {
            self.checkpoint(cx);
            cx.notify();
        }
    }
}
