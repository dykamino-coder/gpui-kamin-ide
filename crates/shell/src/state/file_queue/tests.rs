//! Проверяем порядок через события настоящего обработчика и связанные переименования.
use super::*;
use gpui::{AppContext as _, TestAppContext};
use std::{
    fs,
    time::{Duration, Instant},
};

fn finish(
    root: &mut RootView,
    rx: &smol::channel::Receiver<ShellEvent>,
    cx: &mut gpui::Context<RootView>,
) -> String {
    let mut notice = String::new();
    let start = Instant::now();
    loop {
        assert!(start.elapsed() < Duration::from_secs(15));
        match rx.try_recv() {
            Ok(ev @ ShellEvent::Ed(EdEvent::FsFinished(_))) => {
                root.apply(ev, cx);
                return notice;
            }
            Ok(ShellEvent::Toast(t)) => notice = t.message,
            Ok(ev @ ShellEvent::Ed(_)) => {
                root.apply(ev, cx);
            }
            Ok(_) => {}
            Err(_) => std::thread::sleep(Duration::from_millis(2)),
        }
    }
}

#[gpui::test]
fn failed_undo_retries_and_rapid_undos_follow_the_renames(cx: &mut TestAppContext) {
    with_project(cx, |root, rx, cx| {
        let dir = crate::test_temp::dir("undo-queue");
        fs::create_dir_all(&dir).unwrap();
        let (a, b, c) = (dir.join("a"), dir.join("b"), dir.join("c"));
        fs::write(&a, "original").unwrap();
        for (from, to) in [(&a, &b), (&b, &c)] {
            fs::rename(from, to).unwrap();
            let record = Record::capture(
                "p".into(),
                FsUndo::Rename {
                    from: from.display().to_string(),
                    to: to.display().to_string(),
                },
            )
            .unwrap();
            root.apply(ShellEvent::Ed(EdEvent::PushFsUndo(record)), cx);
        }
        fs::write(&b, "occupied").unwrap();
        root.undo_fs();
        root.apply(ShellEvent::Ed(EdEvent::UndoFsOp), cx);
        assert!(finish(root, rx, cx).contains("already exists"));
        assert_eq!(root.fs_undo.len(), 2);
        assert!(root.file_queue.undoing.is_none());
        assert_eq!(fs::read(&b).unwrap(), b"occupied");
        fs::remove_file(&b).unwrap();

        root.undo_fs();
        root.undo_fs();
        assert_eq!(root.fs_undo.len(), 2);
        assert!(finish(root, rx, cx).contains("Renamed back to b"));
        assert!(finish(root, rx, cx).contains("Renamed back to a"));
        assert_eq!(fs::read(a).unwrap(), b"original");
        assert!(root.fs_undo.is_empty());
    });
}

#[gpui::test]
fn successful_permanent_deletion_does_not_show_a_warning(cx: &mut TestAppContext) {
    with_project(cx, |root, rx, cx| {
        let dir = crate::test_temp::dir("quiet-delete");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("item");
        fs::write(&path, "delete").unwrap();
        root.delete_entry(path.display().to_string(), true);
        assert!(finish(root, rx, cx).is_empty());
        while let Ok(ev) = rx.try_recv() {
            assert!(!matches!(ev, ShellEvent::Toast(_)));
        }
        assert!(!path.exists());
        assert!(root.fs_undo[0].barrier().is_some());
    });
}

#[gpui::test]
fn irreversible_edit_only_consumes_one_undo(cx: &mut TestAppContext) {
    with_project(cx, |root, rx, cx| {
        let dir = crate::test_temp::dir("undo-stop");
        fs::create_dir_all(&dir).unwrap();
        let (old, new) = (dir.join("old"), dir.join("new"));
        fs::write(&new, "kept").unwrap();
        root.push_undo(
            Record::capture(
                "p".into(),
                FsUndo::Rename {
                    from: old.display().to_string(),
                    to: new.display().to_string(),
                },
            )
            .unwrap(),
        );
        let other = dir.join("other");
        fs::write(&other, "delete").unwrap();
        root.apply(
            ShellEvent::Ed(EdEvent::FsDeletePermanent(other.display().to_string())),
            cx,
        );
        finish(root, rx, cx);
        root.undo_fs();
        root.undo_fs();
        assert!(finish(root, rx, cx).contains("cannot be undone"));
        assert!(root.file_queue.undoing.is_none());
        assert_eq!(root.fs_undo.len(), 1);
        assert_eq!(fs::read(new).unwrap(), b"kept");
        root.undo_fs();
        assert!(finish(root, rx, cx).contains("Renamed back to old"));
        assert_eq!(fs::read(old).unwrap(), b"kept");
        assert!(!other.exists());
    });
}

#[gpui::test]
fn a_slow_edit_does_not_hold_up_an_independent_file(cx: &mut TestAppContext) {
    with_project(cx, |root, rx, cx| {
        let dir = crate::test_temp::dir("independent-edit");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("neighbor");
        fs::write(&path, "delete").unwrap();
        let (release, wait) = std::sync::mpsc::channel();
        root.queue_edit(None, move |_| wait.recv().is_ok());
        root.delete_entry(path.display().to_string(), true);
        assert!(finish(root, rx, cx).is_empty());
        assert!(!path.exists());
        root.undo_fs();
        let mut warned = false;
        while let Ok(ev) = rx.try_recv() {
            if let ShellEvent::Toast(t) = ev {
                warned |= t.message.contains("Try Undo again");
            }
        }
        assert!(warned);
        assert_eq!(root.fs_undo.len(), 1);
        release.send(()).unwrap();
        finish(root, rx, cx);
    });
}

#[gpui::test]
fn undo_follows_command_order_even_when_the_first_edit_finishes_last(cx: &mut TestAppContext) {
    with_project(cx, |root, rx, cx| {
        let dir = crate::test_temp::dir("command-order");
        fs::create_dir_all(&dir).unwrap();
        let (release, wait) = std::sync::mpsc::channel();
        for (name, gate) in [("first", Some(wait)), ("second", None)] {
            let tx = root.tx.clone();
            let src = dir.join(name);
            let dst = src.with_extension("moved");
            fs::write(&src, name).unwrap();
            root.queue_edit(None, move |order| {
                if let Some(gate) = gate {
                    gate.recv().unwrap();
                }
                fs::rename(&src, &dst).unwrap();
                file_undo::record(
                    &tx,
                    Some("p"),
                    order,
                    FsUndo::Rename {
                        from: src.display().to_string(),
                        to: dst.display().to_string(),
                    },
                );
                true
            });
        }
        finish(root, rx, cx);
        assert!(dir.join("second.moved").exists());
        release.send(()).unwrap();
        finish(root, rx, cx);
        root.undo_fs();
        root.undo_fs();
        assert!(finish(root, rx, cx).contains("Renamed back to second"));
        assert!(finish(root, rx, cx).contains("Renamed back to first"));
    });
}

fn with_project(
    cx: &mut TestAppContext,
    check: impl FnOnce(
        &mut RootView,
        &smol::channel::Receiver<ShellEvent>,
        &mut gpui::Context<RootView>,
    ),
) {
    cx.update(gpui_component::init);
    let (tx, rx) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    view.update(cx, |root, cx| {
        let sessions = serde_json::json!({
            "projects": [],
            "sessions": [{
                "id": "A", "name": "A", "projectId": "p",
                "open": true, "createdAt": 1, "lastOpened": 1
            }],
            "activeSessionId": "A"
        });
        root.apply(ShellEvent::Sessions(sessions), cx);
        while rx.try_recv().is_ok() {}
        check(root, &rx, cx);
    });
}
