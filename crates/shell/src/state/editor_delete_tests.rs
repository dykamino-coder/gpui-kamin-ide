use super::*;
use crate::{events::EdEvent, host_link::ShellEvent, state::model::RootView};
use std::fs;

#[gpui::test]
fn file_safety_2_delete_with_stashed_draft(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let dir = crate::test_temp::dir("safety-delete");
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("draft.rs");
    fs::write(&file, "disk").unwrap();
    let mut t = tab(file.to_str().unwrap(), "private draft", cx);
    t.dirty = true;
    t.base = crate::editor_file::read(&file).unwrap().base;
    cx.update(|_, cx| {
        root.update(cx, |root, cx| {
            root.apply(ShellEvent::Sessions(serde_json::json!({
                "projects":[],"sessions":[{"id":"A","name":"A","projectId":"project","open":true,"createdAt":1,"lastOpened":1}],
                "activeSessionId":"A"
            })),cx);
            while rx.try_recv().is_ok() {}
            root.ed
                .editor_tabs_stash
                .insert("inactive".into(), (vec![t], 0));
            let path = dir.display().to_string();
            root.apply(ShellEvent::Ed(EdEvent::FsDeletePermanent(path.clone())), cx);
            let ShellEvent::Toast(warning) = rx.recv_blocking().unwrap() else {
                panic!("missing draft warning")
            };
            assert!(warning.message.contains("draft.rs"));
            assert_eq!(fs::read(&file).unwrap(), b"disk");
            let record = |project: &str| crate::file_undo::Record::capture(
                project.into(), crate::host_link::FsUndo::Create(path.clone())
            ).unwrap();
            root.fs_undo.push(record("project"));
            root.fs_undo.push(record("other"));
            assert!(root.take_undo().is_none());
            assert_eq!(root.fs_undo.len(),2);
            root.checkpoint(cx);
            root.ed.editor_tabs_stash.clear();
            // A journal entry still protects the file even before session restore.
            assert!(!root.allow_file_removal(&path));
            root.restore_owned("inactive");
            assert!(!root.allow_file_removal(&path));
            assert!(root.allow_file_removal(&dir.join("other").display().to_string()));
            root.ed.owners.pending.clear();
            assert!(root.allow_file_removal(&path));
            assert_eq!(root.take_undo().unwrap().project, "project");
            assert_eq!(root.fs_undo.len(),1);
            assert_eq!(root.fs_undo[0].project,"other");
        })
    });
}
