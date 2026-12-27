//! Closed sessions keep their tabs. Deleted owners leave recoverable drafts only.
use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};

use kamin_model::SessionsSnapshot;

use crate::root::RootView;

/// Whether `id` may keep stashed state: the session still exists, or no
/// snapshot has arrived yet.
pub(crate) fn session_alive(id: &str, snap: Option<&SessionsSnapshot>) -> bool {
    snap.is_none_or(|s| s.sessions.iter().any(|x| x.id == id))
}

// Build at most once per prune, only when a collection actually has an owner.
fn live_ids(snap: Option<&SessionsSnapshot>) -> impl Fn(&str) -> bool + '_ {
    let ids = OnceCell::<HashSet<&str>>::new();
    move |id| {
        snap.is_none_or(|s| {
            ids.get_or_init(|| s.sessions.iter().map(|x| x.id.as_str()).collect())
                .contains(id)
        })
    }
}

fn retain_alive<V>(stash: &mut HashMap<String, V>, alive: impl Fn(&str) -> bool) {
    stash.retain(|id, _| alive(id));
}

impl RootView {
    /// Release the stashed tabs and URLs of deleted sessions.
    pub(crate) fn prune_session_stash(&mut self) {
        let alive = live_ids(self.sessions.as_ref());
        let state = &mut self.ed.owners;
        self.ed.editor_tabs_stash.retain(|id, (tabs, _)| {
            if alive(id) {
                return true;
            }
            crate::editor_lsp::HostLsp::close(tabs.iter().map(|t| t.path.clone()).collect());
            false
        });
        state.offered.retain(|id| !alive(id));
        state.loaded.retain(|id| alive(id));
        state
            .pending
            .retain(|r| r.owner.is_empty() || alive(&r.owner));
        retain_alive(&mut state.layouts, &alive);
        retain_alive(&mut state.errors, &alive);
        let before = state.journal.books.len();
        state
            .journal
            .books
            .retain(|id, s| alive(id) || s.tabs.iter().any(|e| e.draft.is_some()));
        if before != state.journal.books.len() {
            state.journal.write();
        }

        retain_alive(&mut self.browser_url_stash, alive);
        self.announce_recovery();
        self.offer_orphan();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn snap(ids: &[&str]) -> SessionsSnapshot {
        let sessions: Vec<_> = ids
            .iter()
            .map(|id| {
                json!({"id": id, "name": id, "projectId": "p1", "lastOpened": 1u64,
                       "createdAt": 1u64, "pinned": false, "color": "#89b4fa", "open": false})
            })
            .collect();
        serde_json::from_value(json!({
            "projects": [{"id": "p1", "folderPath": null, "createdAt": 1u64}],
            "sessions": sessions,
            "activeSessionId": null
        }))
        .expect("snapshot shape")
    }

    #[test]
    fn deleted_sessions_lose_their_stash() {
        let mut stash: HashMap<String, u32> =
            [("a".into(), 1), ("b".into(), 2), ("c".into(), 3)].into();
        retain_alive(&mut stash, live_ids(Some(&snap(&["a", "c"]))));
        let mut left: Vec<_> = stash.keys().cloned().collect();
        left.sort();
        assert_eq!(left, ["a", "c"]);
    }

    #[test]
    fn closed_but_listed_sessions_keep_their_stash() {
        // `open: false` (tab closed) is still a listed session: reopening it
        // brings its file tabs back, so its stash stays.
        let mut stash: HashMap<String, u32> = [("a".into(), 1)].into();
        retain_alive(&mut stash, live_ids(Some(&snap(&["a"]))));
        assert_eq!(stash.len(), 1);
    }

    #[test]
    fn nothing_is_dropped_before_the_first_snapshot() {
        let mut stash: HashMap<String, u32> = [("a".into(), 1)].into();
        retain_alive(&mut stash, live_ids(None));
        assert_eq!(stash.len(), 1);
        assert!(session_alive("a", None));
        assert!(!session_alive("a", Some(&snap(&["b"]))));
    }

    #[test]
    fn many_closed_sessions_keep_their_tabs() {
        let ids: Vec<_> = (0..1000).map(|n| n.to_string()).collect();
        let snapshot = snap(&ids.iter().map(String::as_str).collect::<Vec<_>>());
        let mut stash: HashMap<_, _> = ids[..999].iter().cloned().map(|id| (id, ())).collect();
        let start = std::time::Instant::now();
        retain_alive(&mut stash, live_ids(Some(&snapshot)));
        eprintln!("retain 999 entries {:?}", start.elapsed());
        assert_eq!(stash.len(), 999);
    }
}
