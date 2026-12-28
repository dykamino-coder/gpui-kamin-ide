//! What a change on disk means for the tree and for the open files.

use crate::events::EdEvent;
use crate::fs_watch::DiskChanges;
use crate::host_link::{self, ShellEvent};
use crate::root::RootView;
use gpui::Context;
use std::collections::BTreeSet;

impl RootView {
    /// Reads again only the folders whose list changed and the open files that
    /// did. A closed folder keeps its list for the next opening, so it counts too.
    pub(super) fn disk_changed(&self, changes: &DiskChanges, cx: &Context<Self>) {
        // The watch of the project before may have been speaking still.
        if !self.workspace.as_deref().is_some_and(|r| changes.of(r)) {
            return;
        }
        let open: BTreeSet<_> = self
            .ed
            .all_tabs()
            .filter(|tab| !tab.dirty && changes.file(&tab.path))
            .map(|tab| tab.path.clone())
            .collect();
        if !open.is_empty() {
            let open = open.into_iter().collect();
            let _ = self
                .tx
                .try_send(ShellEvent::Ed(EdEvent::FilesChanged(open)));
        }
        let tree = self.tree(cx);
        let known: BTreeSet<_> = tree.expanded.iter().chain(tree.cache.keys()).collect();
        for dir in known.into_iter().filter(|dir| changes.listing(dir)) {
            host_link::request_list_dir(self.tx.clone(), dir.clone());
        }
    }
}
