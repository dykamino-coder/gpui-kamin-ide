use super::{EditorTab, RootView};
use super::{Outbox, outbox::Work};
use crate::{
    editor_file::{Revision, Save},
    host_link,
};
use std::{collections::HashMap, path::Path};

#[derive(Clone, PartialEq)]
pub(crate) struct Stamp {
    pub owner: String,
    pub version: u64,
    pub dirty: bool,
    pub complete: bool,
}
pub(crate) type Mirrors = HashMap<String, Stamp>;

pub(crate) fn owner() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    format!(
        "{}:{}:{}",
        std::process::id(),
        now.as_nanos(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}
pub(super) fn disk_writable(uri: &str) -> bool {
    let path = Path::new(uri);
    path.metadata()
        .is_ok_and(|m| m.is_file() && !m.permissions().readonly())
        && std::fs::OpenOptions::new().write(true).open(path).is_ok()
}
impl EditorTab {
    fn eligible(&self, cx: &gpui::App) -> bool {
        self.base.is_some()
            && Path::new(&self.path).is_absolute()
            && self.input.read(cx).is_editable()
    }
    pub(super) fn writable(&self, cx: &gpui::App) -> bool {
        self.eligible(cx) && disk_writable(&self.path)
    }
    pub(in crate::state) fn commit_document(
        &mut self,
        expected: Option<Revision>,
        sender: &Outbox,
        cx: &gpui::App,
    ) -> std::io::Result<Save> {
        let text = self.input.read(cx).text().to_string();
        let result = crate::editor_file::save(self.path.as_ref(), &text, expected)?;
        if let Save::Saved(base) = result {
            self.base = Some(base);
            self.dirty = false;
            self.publish_save(sender);
        }
        Ok(result)
    }
    pub(in crate::state) fn publish_save(&self, sender: &Outbox) {
        if let Some(client) = host_link::client() {
            sender.send(
                &client,
                &self.path,
                &self.document_owner,
                Work::Save(self.edit_revision),
            );
        }
    }
}

impl RootView {
    pub(super) fn published_tabs(&self) -> HashMap<&str, &EditorTab> {
        let mut winners = HashMap::new();
        let mut stashes: Vec<_> = self.ed.editor_tabs_stash.iter().collect();
        stashes.sort_by_key(|(id, _)| *id);
        for tab in stashes
            .into_iter()
            .flat_map(|(_, (tabs, _))| tabs)
            .chain(&self.ed.editor_tabs)
        {
            winners.insert(tab.path.as_str(), tab);
        }
        winners
    }

    pub(in crate::state) fn sync_documents(&mut self, cx: &gpui::App) {
        let Some(client) = host_link::client() else {
            return;
        };
        self.sync_documents_on(&client, cx);
    }
    pub(in crate::state) fn sync_documents_on(
        &mut self,
        client: &std::sync::Arc<kamin_ws::WsClient>,
        cx: &gpui::App,
    ) {
        let mut prior = std::mem::take(&mut self.ed.owners.mirrors);
        let mut next = Mirrors::new();
        let tabs = self.published_tabs();
        for (uri, old) in &prior {
            if tabs
                .get(uri.as_str())
                .is_none_or(|tab| tab.document_owner != old.owner)
            {
                self.ed
                    .owners
                    .sender
                    .send(client, uri, &old.owner, Work::Close);
            }
        }
        for (uri, tab) in tabs {
            if let Some(old) = prior.remove(uri)
                && old.owner == tab.document_owner
                && old.version == tab.edit_revision
                && old.dirty == tab.dirty
            {
                next.insert(uri.into(), old);
                continue;
            }
            let stamp = Stamp {
                owner: tab.document_owner.clone(),
                version: tab.edit_revision,
                dirty: tab.dirty,
                complete: tab.eligible(cx),
            };
            self.ed.owners.sender.send(
                client,
                uri,
                &stamp.owner,
                Work::Open {
                    stamp: stamp.clone(),
                    text: tab.input.read(cx).text().clone(),
                },
            );
            next.insert(uri.into(), stamp);
        }
        self.ed.owners.mirrors = next;
    }
}
