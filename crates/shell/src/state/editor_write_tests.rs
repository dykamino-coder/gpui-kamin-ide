//! Interleave UI work with queued disk completions deterministically.
use super::*;
use crate::state::extension_documents::Reply;
use std::{cell::Cell, rc::Rc, time::Instant};

#[gpui::test]
fn save_response_and_close_wait_for_disk(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, _) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let editor = fixture("recorded", cx);
    let path = editor.path.clone();
    let action = save(&editor);
    let result = Rc::new(Cell::new(None));
    root.update(cx, |view, cx| {
        view.ed.editor_tabs.push(editor);
        let start = Instant::now();
        view.submit_document(action, Reply::Test(result.clone()), cx);
        eprintln!("editor perf submit save {:?}", start.elapsed());
        view.request_editor_close(|_| true);
        assert!(view.ed.writes.busy);
        assert_eq!(view.ed.editor_tabs.len(), 1);
        assert!(result.get().is_none());
        assert_eq!(std::fs::read(&path).unwrap(), b"original");
    });
    cx.run_until_parked();
    assert_eq!(result.get(), Some(true));
    assert_eq!(std::fs::read(&path).unwrap(), b"recorded");
    root.update(cx, |view, _| assert!(view.ed.editor_tabs.is_empty()));
}

#[gpui::test]
fn save_all_refusal_preserves_edits_and_defers_quit(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let editor = fixture("unsaved", cx);
    let path = editor.path.clone();
    std::fs::write(&path, "outside").unwrap();
    let result = Rc::new(Cell::new(None));
    root.update(cx, |view, cx| {
        view.ed.editor_tabs.push(editor);
        let start = Instant::now();
        view.submit_document(Action::SaveAll, Reply::Test(result.clone()), cx);
        eprintln!("editor perf submit saveAll {:?}", start.elapsed());
        view.request_quit(false, cx);
        assert!(result.get().is_none());
        assert!(
            std::iter::from_fn(|| rx.try_recv().ok())
                .all(|event| !matches!(event, crate::host_link::ShellEvent::OpenModal(_)))
        );
        assert!(view.saving_for_quit.is_none());
    });
    cx.run_until_parked();
    assert_eq!(result.get(), Some(false));
    assert_eq!(std::fs::read(&path).unwrap(), b"outside");
    root.update(cx, |view, cx| {
        let t = &view.ed.editor_tabs[0];
        assert!(t.dirty);
        assert_eq!(t.input.read(cx).text().to_string(), "unsaved");
        assert!(view.saving_for_quit.is_none());
    });
    assert!(
        std::iter::from_fn(|| rx.try_recv().ok())
            .any(|event| matches!(event, crate::host_link::ShellEvent::OpenModal(_)))
    );
}

#[gpui::test]
fn newer_edits_survive_and_next_save_uses_committed_base(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, _) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let editor = fixture("first", cx);
    let path = editor.path.clone();
    cx.update(|window, cx| {
        root.update(cx, |view, cx| {
            view.ed.editor_tabs.push(editor);
            view.save_editor(cx);
            let tab = &mut view.ed.editor_tabs[0];
            tab.input
                .update(cx, |st, cx| st.set_value("second", window, cx));
            tab.edit_revision += 1;
            view.ed.writes.pending.push_back(Box::new(|view, _| {
                assert!(view.ed.editor_tabs[0].dirty);
            }));
            view.save_editor(cx);
        })
    });
    cx.run_until_parked();
    assert_eq!(std::fs::read(&path).unwrap(), b"second");
    root.update(cx, |view, _| assert!(!view.ed.editor_tabs[0].dirty));
}

#[gpui::test]
fn queued_save_keeps_the_selected_buffer_after_switch(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, _) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let a = fixture("alpha", cx);
    let b = fixture("beta", cx);
    let path = b.path.clone();
    root.update(cx, |view, cx| {
        view.ed.editor_tabs = vec![a, b];
        view.save_editor(cx);
        view.ed.editor_active = 1;
        view.save_editor(cx);
        view.ed.editor_active = 0;
    });
    cx.run_until_parked();
    assert_eq!(std::fs::read(&path).unwrap(), b"beta");
    root.update(cx, |view, _| assert!(view.dirty_revisions().is_empty()));
}

#[gpui::test]
fn edit_during_extension_preflight_cancels_the_write(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, _) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let editor = fixture("before", cx);
    let path = editor.path.clone();
    let action = save(&editor);
    let result = Rc::new(Cell::new(None));
    cx.update(|window, cx| {
        root.update(cx, |view, cx| {
            view.ed.editor_tabs.push(editor);
            view.submit_document(action, Reply::Test(result.clone()), cx);
            let tab = &mut view.ed.editor_tabs[0];
            tab.input
                .update(cx, |st, cx| st.set_value("after", window, cx));
            tab.edit_revision += 1;
        })
    });
    cx.run_until_parked();
    assert_eq!(result.get(), Some(false));
    assert_eq!(std::fs::read(&path).unwrap(), b"original");
    root.update(cx, |view, cx| {
        let tab = &view.ed.editor_tabs[0];
        assert!(tab.dirty);
        assert_eq!(tab.input.read(cx).text().to_string(), "after");
    });
}

#[gpui::test]
fn queued_ctrl_s_saves_the_latest_revision(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, _) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let a = fixture("alpha", cx);
    let b = fixture("beta", cx);
    let path = b.path.clone();
    cx.update(|window, cx| {
        root.update(cx, |view, cx| {
            view.ed.editor_tabs = vec![a, b];
            view.save_editor(cx);
            view.ed.editor_active = 1;
            view.save_editor(cx);
            let tab = &mut view.ed.editor_tabs[1];
            tab.input
                .update(cx, |st, cx| st.set_value("beta!", window, cx));
            tab.edit_revision += 1;
            view.ed.editor_active = 0;
        })
    });
    cx.run_until_parked();
    assert_eq!(std::fs::read(path).unwrap(), b"beta!");
}

#[gpui::test]
fn ctrl_s_retry_after_typing(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, _) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let tab = fixture("alpha", cx);
    let path = tab.path.clone();
    let link = format!("{path}-link");
    std::fs::hard_link(&path, &link).unwrap();
    root.update(cx, |view, cx| {
        view.ed.editor_tabs.push(tab);
        view.save_editor(cx);
    });
    cx.run_until_parked();
    std::fs::remove_file(link).unwrap();
    cx.update(|window, cx| {
        root.update(cx, |view, cx| {
            assert!(view.ed.writes.busy);
            let tab = &mut view.ed.editor_tabs[0];
            tab.input
                .update(cx, |st, cx| st.set_value("alpha!", window, cx));
            tab.edit_revision += 1;
        })
    });
    cx.executor()
        .advance_clock(std::time::Duration::from_millis(100));
    cx.run_until_parked();
    assert_eq!(std::fs::read(path).unwrap(), b"alpha!");
}

#[gpui::test]
fn slow_write_names_file_on_exit_after_three_seconds(cx: &mut TestAppContext) {
    use crate::host_link::ShellEvent;
    let cx = window(cx);
    let (tx, rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let (release, gate) = smol::channel::bounded(1);
    let tab = fixture("alpha", cx);
    let path = tab.path.clone();
    let b = fixture("beta", cx);
    root.update(cx, |view, cx| {
        view.ed.editor_tabs = vec![tab, b];
        view.ed.writes.gate = Some(gate);
        view.save_editor(cx);
        view.ed.editor_active = 1;
        view.request_quit(false, cx);
    });
    let messages = || {
        std::iter::from_fn(|| rx.try_recv().ok()).filter(|event|
        matches!(event,ShellEvent::Toast(t) if t.message.contains(&crate::file_names::basename_of(&path)))).count()
    };
    cx.run_until_parked();
    for (millis, count) in [(2999, 0), (1, 1), (3000, 0)] {
        cx.executor()
            .advance_clock(std::time::Duration::from_millis(millis));
        cx.run_until_parked();
        assert_eq!(messages(), count);
    }
    release.try_send(()).unwrap();
    cx.run_until_parked();
    assert_eq!(std::fs::read(path).unwrap(), b"alpha");
}
