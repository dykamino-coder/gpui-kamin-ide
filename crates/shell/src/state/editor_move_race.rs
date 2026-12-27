//! A blocked atomic save must lose authority when its editor follows a move.
use super::*;
use crate::{
    events::TreeEvent,
    host_link::ShellEvent,
    state::model::RootView,
    ui::modal::{Modal, ModalAction},
};
use std::{fs, time::Duration};

#[gpui::test]
fn file_safety_2_save_in_flight_cannot_recreate_the_moved_name(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let dir = crate::test_temp::dir("move-save-race");
    fs::create_dir_all(&dir).unwrap();
    let before = dir.join("before.txt");
    let after = dir.join("after.txt");
    fs::write(&before, "original").unwrap();
    fs::hard_link(&before, dir.join("link")).unwrap();
    let mut t = tab(before.to_str().unwrap(), "my draft", cx);
    t.dirty = true;
    t.base = crate::editor_file::read(&before).unwrap().base;
    cx.update(|_, cx| {
        root.update(cx, |r, cx| {
            r.ed.editor_tabs_session = Some("A".into());
            r.ed.editor_tabs = vec![t];
            // The hard link forces the first write to schedule a retry.
            r.save_editor(cx);
            r.run_modal_action(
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
                        path: before.display().to_string(),
                    },
                },
                Some("after.txt".into()),
                cx,
            );
            loop {
                match rx.recv_blocking().unwrap() {
                    ShellEvent::Tree(TreeEvent::RefreshTree) => break,
                    ev @ ShellEvent::Ed(_) => {
                        r.apply(ev, cx);
                    }
                    _ => {}
                }
            }
        })
    });
    cx.run_until_parked();
    cx.executor().advance_clock(Duration::from_millis(100));
    cx.run_until_parked();
    cx.update(|_, cx| {
        root.update(cx, |r, cx| {
            // Even accepting a delayed Recreate prompt cannot restore the old name.
            while let Ok(event) = rx.try_recv() {
                if let ShellEvent::OpenModal(modal) = event
                    && matches!(modal.action, ModalAction::OverwriteEditor { .. })
                {
                    r.run_modal_action(modal, None, cx);
                }
            }
            assert!(
                !before.exists(),
                "the scheduled save recreated the old path"
            );
            assert_eq!(fs::read(&after).unwrap(), b"original");
            assert_eq!(r.ed.editor_tabs[0].path, after.display().to_string());
            assert!(r.ed.editor_tabs[0].dirty);
            assert_eq!(
                r.ed.editor_tabs[0].input.read(cx).value().to_string(),
                "my draft"
            );
        })
    });
}

#[gpui::test]
fn file_safety_2_move_delivers_both_replies_before_close_and_open(cx: &mut TestAppContext) {
    let visual = window(cx);
    let (tx, _rx) = smol::channel::unbounded();
    let root = visual.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let mut first = tab("old.rs", "edited", visual);
    first.dirty = true;
    visual.update(|_, cx| {
        root.update(cx, |root, cx| {
            root.ed.editor_tabs_session = Some("test".into());
            root.ed.editor_tabs.push(first);
            root.verify_move_delivery("renamed.rs".into(), cx);
        })
    });
}

#[gpui::test]
fn move_review_collision_is_local_to_one_session(cx: &mut TestAppContext) {
    let visual = window(cx);
    let (tx, rx) = smol::channel::unbounded();
    let root = visual.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let a = tab("before.txt", "a", visual);
    let b = tab("after.txt", "b", visual);
    let c = vec![
        tab("before.txt", "one", visual),
        tab("after.txt", "two", visual),
    ];
    visual.update(|_, cx| {
        root.update(cx, |r, cx| {
            r.ed.editor_tabs_session = Some("A".into());
            r.ed.editor_tabs.push(a);
            r.ed.editor_tabs_stash.insert("B".into(), (vec![b], 0));
            r.ed.editor_tabs_stash.insert("Collision".into(), (c, 0));
            r.checkpoint(cx);
            r.relink_editors("before.txt", "after.txt", cx);
            assert_eq!(r.ed.editor_tabs[0].path, "after.txt");
            assert_eq!(r.ed.editor_tabs_stash["B"].0[0].path, "after.txt");
            assert_eq!(r.ed.editor_tabs_stash["Collision"].0[0].path, "before.txt");
            assert_eq!(r.ed.owners.journal.books["A"].tabs[0].path, "after.txt");
            assert_eq!(
                r.ed.owners.journal.books["Collision"].tabs[0].path,
                "before.txt"
            );
            assert!(std::iter::from_fn(|| rx.try_recv().ok()).any(
                |event| matches!(event,ShellEvent::Toast(t) if t.message.contains("Collision"))
            ));
        })
    });
}

#[gpui::test]
fn move_review_reload_instead_of_carrying_read_error(cx: &mut TestAppContext) {
    let visual = window(cx);
    let (tx, _rx) = smol::channel::unbounded();
    let root = visual.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let dir = crate::test_temp::dir("move-reread");
    fs::create_dir_all(&dir).unwrap();
    let old = dir.join("before.txt").display().to_string();
    let new = dir.join("after.txt").display().to_string();
    fs::write(&new, "restored").unwrap();
    let mut t = tab(&old, "", visual);
    t.dirty = false;
    visual.update(|window, cx| {
        root.update(cx, |r, cx| {
            r.ed.editor_tabs_session = Some("A".into());
            r.ed.editor_tabs.push(t);
            r.ed.editor_errors
                .insert(old.clone(), "file not found".into());
            r.relink_editors(&old, &new, cx);
            assert!(r.ed.editor_errors.is_empty());
            r.frame_editor_reload(window, cx);
        })
    });
    assert_eq!(text_after_read(&root, visual), "restored");
}

/// Lets the background read finish, then applies its reply.
fn text_after_read(root: &Entity<RootView>, cx: &mut VisualTestContext) -> String {
    cx.run_until_parked();
    cx.update(|window, cx| {
        root.update(cx, |r, cx| {
            r.frame_editor_reload(window, cx);
            r.ed.editor_tabs[0].input.read(cx).value().to_string()
        })
    })
}

#[gpui::test]
fn a_move_repeats_the_read_it_retired(cx: &mut TestAppContext) {
    let visual = window(cx);
    for failed in [false, true] {
        let (tx, _rx) = smol::channel::unbounded();
        let root = visual.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
        let dir = crate::test_temp::dir(&format!("move-retired-read-{failed}"));
        fs::create_dir_all(&dir).unwrap();
        let old = dir.join("before.txt").display().to_string();
        let new = dir.join("after.txt").display().to_string();
        let mut t = tab(&old, "stale", visual);
        t.dirty = false;
        if failed {
            t.reload_error = Some("file not found".into());
        } else {
            fs::write(&old, "from disk").unwrap();
        }
        visual.update(|window, cx| {
            root.update(cx, |r, cx| {
                r.ed.editor_tabs_session = Some("A".into());
                r.ed.editor_tabs.push(t);
                if !failed {
                    r.ed.pending_reload.push(old.clone());
                    r.frame_editor_reload(window, cx);
                }
            })
        });
        // The reply for the old name is ready, but no frame has applied it.
        visual.run_until_parked();
        if failed {
            fs::write(&new, "from disk").unwrap();
        } else {
            fs::rename(&old, &new).unwrap();
        }
        visual.update(|window, cx| {
            root.update(cx, |r, cx| {
                r.relink_editors(&old, &new, cx);
                r.frame_editor_reload(window, cx);
            })
        });
        assert_eq!(
            text_after_read(&root, visual),
            "from disk",
            "failed {failed}"
        );
        root.update(visual, |r, _| {
            assert!(r.ed.editor_tabs[0].reload_error.is_none())
        });
    }
}
