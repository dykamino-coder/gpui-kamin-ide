//! Exercise real file operations with two independent editors of one disk file.
use super::*;
use crate::{
    events::{EdEvent, TreeEvent},
    host_link::ShellEvent,
    state::model::RootView,
    ui::modal::{Modal, ModalAction},
};
use std::{
    fs,
    path::Path,
    time::{Duration, Instant},
};

fn dirty(path: &Path, value: &str, cx: &mut VisualTestContext) -> EditorTab {
    let mut editor = tab(path.to_str().unwrap(), value, cx);
    editor.base = crate::editor_file::read(path).unwrap().base;
    editor.dirty = true;
    editor.pinned = true;
    editor
}

fn finish(
    root: &mut RootView,
    rx: &smol::channel::Receiver<ShellEvent>,
    cx: &mut gpui::Context<RootView>,
) {
    let start = Instant::now();
    loop {
        assert!(start.elapsed() < Duration::from_secs(30));
        match rx.try_recv() {
            Ok(ShellEvent::Tree(TreeEvent::RefreshTree)) => break,
            Ok(ev @ ShellEvent::Ed(_)) => {
                root.apply(ev, cx);
            }
            Ok(_) => {}
            Err(_) => std::thread::sleep(Duration::from_millis(2)),
        }
    }
}

#[gpui::test]
fn file_safety_2_moves_open_directory(cx: &mut TestAppContext) {
    exercise_move(cx, false)
}
#[gpui::test]
fn file_safety_2_renames_open_file(cx: &mut TestAppContext) {
    exercise_move(cx, true)
}

fn exercise_move(cx: &mut TestAppContext, rename: bool) {
    let cx = window(cx);
    let (tx, rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let dir = crate::test_temp::dir(if rename { "move-rename" } else { "move-folder" });
    let source = dir.join("source");
    let dest = dir.join("dest");
    fs::create_dir_all(&source).unwrap();
    fs::create_dir_all(&dest).unwrap();
    let path = source.join("before.rs");
    let after = if rename {
        source.join("after.rs")
    } else {
        dest.join("source").join("before.rs")
    };
    fs::write(&path, "old").unwrap();
    let a = dirty(&path, "A draft", cx);
    let b = dirty(&path, "B draft", cx);
    cx.update(|_, cx| {
        root.update(cx, |root, cx| {
            root.apply(ShellEvent::Sessions(serde_json::json!({
                "projects":[],"sessions":[{"id":"A","name":"A","projectId":"project","open":true,"createdAt":1,"lastOpened":1}],
                "activeSessionId":"A"
            })),cx);
            // Discard the session switch's tree refresh before the filesystem job.
            while rx.try_recv().is_ok() {}
            root.ed.editor_tabs = vec![a];
            root.ed.editor_tabs_stash.insert("B".into(), (vec![b], 0));
            root.checkpoint(cx);
            // A third editor has not yet been restored. A fourth has an old
            // read in flight. Neither can depend on the visible session.
            let owners = &mut root.ed.owners;
            owners
                .journal
                .books
                .insert("sleeping".into(), owners.journal.books["B"].clone());
            root.enqueue_open(
                "opening".into(),
                crate::state::editor_journal::Entry {
                    path: path.display().to_string(),
                    ..Default::default()
                },
                None,
                false,
                true,
            );
            let old_ticket = root.ed.owners.pending[0].ticket;
            if rename {
                root.run_modal_action(
                    Modal {
                        title: "Rename".into(),
                        body: String::new().into(),
                        confirm_label: "Rename".into(),
                        cancel_label: None,
                        danger: false,
                        prompt: None,
                        placeholder: None,
                        validate: None,
                        action: ModalAction::RenameFs {
                            path: path.display().to_string(),
                        },
                    },
                    Some("after.rs".into()),
                    cx,
                );
            } else {
                root.apply(
                    ShellEvent::Ed(EdEvent::FsDropMove {
                        dest: dest.display().to_string(),
                        paths: vec![source.display().to_string()],
                        copy: false,
                    }),
                    cx,
                );
            }
            finish(root, &rx, cx);
            assert_eq!(fs::read(&after).unwrap(), b"old");
            for (id, t) in [
                ("B", &root.ed.editor_tabs_stash["B"].0[0]),
                ("A", &root.ed.editor_tabs[0]),
            ] {
                assert_eq!(Path::new(&t.path), after);
                assert!(t.dirty && t.pinned);
                assert_eq!(t.input.read(cx).value().to_string(), format!("{id} draft"));
                let sheet = &root.ed.owners.journal.books[id];
                assert_eq!(sheet.active.as_deref(), after.to_str());
                assert_eq!(
                    sheet.tabs[0].draft.as_ref().unwrap().1.0.to_string(),
                    format!("{id} draft")
                );
            }
            let owners = &mut root.ed.owners;
            assert_eq!(
                owners.journal.books["sleeping"].active.as_deref(),
                after.to_str()
            );
            assert_eq!(Path::new(&owners.pending[0].entry.path), after);
            owners.complete(old_ticket, Err("late old path".into()));
            assert!(!matches!(&owners.pending[0].reply, Some(Err(_))));
            root.undo_fs();
            finish(root, &rx, cx);
            assert_eq!(fs::read(&path).unwrap(), b"old");
            assert_eq!(Path::new(&root.ed.editor_tabs[0].path), path);
            assert_eq!(Path::new(&root.ed.editor_tabs_stash["B"].0[0].path), path);
        })
    });
}

// A host message takes the same route as the explorer, including undo.
#[gpui::test]
fn host_move_relinks_sessions_and_undo(cx: &mut TestAppContext) {
    let visual = window(cx);
    let (tx, rx) = smol::channel::unbounded();
    let root = visual.update(|_, cx| cx.new(|cx| RootView::initial_state(tx.clone(), cx)));
    let dir = crate::test_temp::dir("host-moved");
    let from = dir.join("source");
    let to = dir.join("target");
    fs::create_dir_all(&from).unwrap();
    let old = from.join("draft.rs");
    fs::write(&old, "disk").unwrap();
    let first = dirty(&old, "a", visual);
    let second = dirty(&old, "b", visual);
    let file = crate::file_undo::open(&from).unwrap();
    let meta = file.metadata().unwrap();
    let id = crate::disk_entry::info(&file).unwrap();
    drop(file);
    let snapshot = serde_json::json!({
        "from":from, "to":to, "project":"project",
        "undo":{"device":id.device.to_string(),"index":id.index.to_string(),"links":id.links.to_string(),
            "size":meta.len().to_string(),
            "modified":meta.modified().unwrap().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos().to_string()}
    });
    fs::rename(&from, &to).unwrap();
    let sessions = serde_json::json!({
        "projects": [],
        "sessions": [{
            "id": "A", "name": "A", "projectId": "project",
            "open": true, "createdAt": 1, "lastOpened": 1
        }],
        "activeSessionId": "A"
    });
    visual.update(|_, cx| {
        root.update(cx, |r, cx| {
            r.apply(ShellEvent::Sessions(sessions), cx);
            while rx.try_recv().is_ok() {}
            r.ed.editor_tabs.push(first);
            r.ed.editor_tabs_stash.insert("B".into(), (vec![second], 0));
            r.checkpoint(cx);
            crate::host::ws_events::dispatch(&tx, "kamin:fs:moved", &snapshot);
            let mut moves = 0;
            while let Ok(event) = rx.try_recv() {
                if matches!(event, ShellEvent::Ed(EdEvent::PathMoved(..))) {
                    moves += 1;
                }
                r.apply(event, cx);
            }
            assert_eq!(moves, 1);
            assert_eq!(Path::new(&r.ed.editor_tabs[0].path), to.join("draft.rs"));
            assert_eq!(
                r.ed.owners.journal.books["B"].active.as_deref(),
                to.join("draft.rs").to_str()
            );
            assert_eq!(r.fs_undo.len(), 1);
            r.undo_fs();
            finish(r, &rx, cx);
            assert_eq!(Path::new(&r.ed.editor_tabs[0].path), old);
            assert_eq!(Path::new(&r.ed.editor_tabs_stash["B"].0[0].path), old);
            assert_eq!(r.ed.editor_tabs[0].input.read(cx).value().to_string(), "a");
            assert_eq!(fs::read(&old).unwrap(), b"disk");
        })
    });
}
