//! Recovery across sessions using synthetic files and a real GPUI input.
use super::*;
use crate::host_link::ShellEvent;
use crate::state::{
    editor_journal::{DraftText, Entry, Sheet},
    model::RootView,
};
use std::sync::Arc;

fn sheet(name: &str) -> Arc<Sheet> {
    let dir = crate::test_temp::dir(name);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(name);
    std::fs::write(&path, "disk").unwrap();
    let base = crate::editor_file::read(&path).unwrap().base.unwrap();
    let path = path.display().to_string();
    Arc::new(Sheet {
        active: Some(path.clone()),
        tabs: vec![Entry {
            path,
            pinned: true,
            draft: Some((
                base,
                DraftText(gpui_component::input::Rope::from_str("draft")),
            )),
        }],
    })
}

fn sessions(active: &str) -> ShellEvent {
    ShellEvent::Sessions(serde_json::json!({
        "projects":[],
        "sessions":(["a","b"].map(|id|serde_json::json!({
            "id":id,"name":id,"projectId":id,"open":true,"createdAt":1,"lastOpened":1
        }))),
        "activeSessionId":active
    }))
}

fn seed(root: &mut RootView) {
    root.ed.owners.journal.books =
        [("a".into(), sheet("a2.txt")), ("b".into(), sheet("b2.txt"))].into();
}

#[gpui::test]
fn live_review_one_notice_across_sessions(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, rx) = smol::channel::unbounded();
    cx.update(|window, cx| {
        let view = cx.new(|cx| RootView::initial_state(tx, cx));
        view.update(cx, |root, cx| {
            seed(root);
            for id in ["a", "b", "a"] {
                root.apply(sessions(id), cx);
                root.frame_editor_open(window, cx);
            }
        });
    });
    let mut notices = Vec::new();
    while let Ok(event) = rx.try_recv() {
        match event {
            ShellEvent::Toast(t) if t.message.contains("Restored") => {
                assert!(t.actions.is_empty());
                notices.push(t.message);
            }
            ShellEvent::OpenModal(m) => panic!("unexpected modal {}", m.title),
            _ => {}
        }
    }
    assert_eq!(notices, ["Restored unsaved edits in a2.txt and b2.txt."]);
}

#[gpui::test]
fn live_review_discard_keeps_tab_membership(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, _rx) = smol::channel::unbounded();
    cx.update(|window, cx| {
        let view = cx.new(|cx| RootView::initial_state(tx, cx));
        view.update(cx, |root, cx| {
            seed(root);
            for id in ["a", "b"] {
                root.apply(sessions(id), cx);
                root.frame_editor_open(window, cx);
            }
            let dir = crate::test_temp::dir("quit-journal");
            std::fs::create_dir_all(&dir).unwrap();
            let journal = dir.join("editors.json");
            std::fs::write(&journal, "{}").unwrap();
            root.ed.owners.journal =
                crate::state::editor_journal::Journal::fixture(journal.clone());
            root.checkpoint(cx);
            assert!(root.ed.owners.journal.flush().recv_blocking().unwrap());
            assert!(
                std::fs::read_to_string(&journal)
                    .unwrap()
                    .contains("\"draft\"")
            );
            let revisions = root.dirty_revisions();
            assert_eq!(revisions.len(), 2);
            root.discard_and_quit(&revisions, cx);
            assert!(root.ed.owners.journal.flush().recv_blocking().unwrap());
            let bytes = std::fs::read_to_string(journal).unwrap();
            let restored: serde_json::Value = serde_json::from_str(&bytes).unwrap();
            for id in ["a", "b"] {
                let book = &root.ed.owners.journal.books[id];
                assert_eq!(book.tabs.len(), 1);
                assert_eq!(restored[id]["tabs"][0]["path"], book.tabs[0].path);
                assert!(restored[id]["tabs"][0]["draft"].is_null());
                let tab = &book.tabs[0];
                assert!(tab.draft.is_none() && tab.pinned);
                assert_eq!(book.active.as_ref(), Some(&tab.path));
                assert_eq!(std::fs::read(&tab.path).unwrap(), b"disk");
            }
        });
    });
}

#[gpui::test]
fn live_review_orphan_prompt_names_first_file(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, rx) = smol::channel::unbounded();
    cx.update(|_, cx| {
        let view = cx.new(|cx| RootView::initial_state(tx, cx));
        view.update(cx, |root, cx| {
            root.ed
                .owners
                .journal
                .books
                .insert("removed".into(), sheet("gone.txt"));
            root.apply(sessions("a"), cx);
            root.ask_discard_orphan("removed".into());
        });
    });
    let mut count = 0;
    while let Ok(event) = rx.try_recv() {
        if let ShellEvent::OpenModal(m) = event {
            assert!(
                m.body.contains("gone.txt") && !m.body.contains("(s)"),
                "{}",
                m.body
            );
            count += 1;
        }
    }
    assert_eq!(count, 2);
}
