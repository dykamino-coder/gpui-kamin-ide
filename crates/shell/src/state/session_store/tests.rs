//! Host refusal, retry and stale replies.

use super::*;
use gpui::{AppContext as _, TestAppContext};
use serde_json::json;

fn snapshot() -> ShellEvent {
    ShellEvent::Sessions(json!({
        "projects": [],
        "sessions": [{
            "id": "a", "projectId": "p", "name": "a",
            "open": true, "createdAt": 1, "lastOpened": 1
        }],
        "activeSessionId": null
    }))
}

#[gpui::test]
fn disconnected_snapshot_cannot_be_closed(cx: &mut TestAppContext) {
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    root.update(cx, |root, cx| {
        root.apply(snapshot(), cx);
        root.apply(ShellEvent::WsDisconnected, cx);
        root.apply(ShellEvent::LocalSessionClosed("a".into()), cx);
        assert!(root.sessions.as_ref().unwrap().sessions[0].open);
    });
}

#[gpui::test]
fn recovery_tests_wait_reject_and_accept_a_late_list(cx: &mut TestAppContext) {
    cx.update(gpui_component::init);
    let (tx, rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    let snap = snapshot();
    root.update(cx, |root, cx| {
        root.apply(
            ShellEvent::SessionListFailed("STORE_UNAVAILABLE".into()),
            cx,
        );
        assert!(
            !std::iter::from_fn(|| rx.try_recv().ok()).any(|e| matches!(e, ShellEvent::Toast(_)))
        );
        assert_eq!(
            root.list_message(),
            Some(crate::ui::sessions_list::UNAVAILABLE)
        );
        root.apply(ShellEvent::ActivateSession("a".into()), cx);
        assert!(root.session_select.store.waiting);
        assert!(root.sessions.is_none() && root.cover_target.is_none());
        root.apply(snap.clone(), cx);
        assert!(!root.session_select.store.waiting);
        root.apply(ShellEvent::LocalSessionPinned("a".into(), true), cx);
        root.apply(ShellEvent::LocalSessionClosed("a".into()), cx);
        let current = &root.sessions.as_ref().unwrap().sessions[0];
        assert!(current.pinned && !current.open);
        for method in ["kamin:sessions:setPinned", "kamin:sessions:deactivate"] {
            let seq = root
                .session_select
                .store
                .request_sequence(method, &[json!("a")]);
            root.apply(
                ShellEvent::SessionMutationFailed(method, "a".into(), seq),
                cx,
            );
        }
        let current = &root.sessions.as_ref().unwrap().sessions[0];
        assert!(current.open && !current.pinned);
        root.apply(ShellEvent::LocalSessionPinned("a".into(), true), cx);
        let stale = ShellEvent::SessionMutationFailed("kamin:sessions:setPinned", "a".into(), 1);
        root.apply(stale, cx);
        assert!(root.sessions.as_ref().unwrap().sessions[0].pinned);
        root.wait_for_session_list();
        root.apply(ShellEvent::LocalSessionClosed("a".into()), cx);
        assert!(root.sessions.as_ref().unwrap().sessions[0].open);
        root.apply(snap, cx);
        assert!(!root.session_select.store.waiting);
        assert!(!root.sessions.as_ref().unwrap().sessions[0].pinned);
    });
}

#[gpui::test]
fn store_display_startup_is_quiet(cx: &mut TestAppContext) {
    cx.update(gpui_component::init);
    let (tx, _) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    view.update(cx, |root, _| {
        assert!(root.session_select.store.waiting);
        assert!(root.list_message().is_none());
    });
}

#[gpui::test]
fn store_display_disconnect_preserves_rows_and_chips(cx: &mut TestAppContext) {
    cx.update(gpui_component::init);
    let (tx, _) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    view.update(cx, |root, cx| {
        root.apply(snapshot(), cx);
        let count = |root: &RootView| {
            let Some(s) = root.visible_list() else {
                return (0, 0);
            };
            let chips = crate::ui::session_tabs::ordered_chips(&s.sessions, &root.chip_order);
            (s.sessions.len(), chips.len())
        };
        assert_eq!(count(root), (1, 1));
        root.apply(ShellEvent::WsDisconnected, cx);
        assert_eq!(count(root), (1, 1));
        assert_eq!(root.list_message(), Some("Reconnecting…"));
    });
}

#[gpui::test]
fn store_display_failure_is_not_duplicated(cx: &mut TestAppContext) {
    cx.update(gpui_component::init);
    let (tx, rx) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    view.update(cx, |root, cx| {
        for _ in 0..2 {
            root.apply(
                ShellEvent::SessionListFailed("STORE_UNAVAILABLE".into()),
                cx,
            );
        }
        assert!(
            !std::iter::from_fn(|| rx.try_recv().ok()).any(|e| matches!(e, ShellEvent::Toast(_)))
        );
        let text = root.list_message().unwrap();
        assert!(!text.contains("STORE_UNAVAILABLE") && text.contains("automatically"));
    });
}

#[gpui::test]
fn store_display_only_slow_start_shows_error(cx: &mut TestAppContext) {
    cx.update(gpui_component::init);
    let clock = cx.background_executor.clone();
    let (tx, _) = smol::channel::unbounded();
    let view = cx.new(|cx| {
        RootView::start_list_deadline(cx);
        RootView::initial_state(tx, cx)
    });
    clock.run_until_parked();
    clock.advance_clock(std::time::Duration::from_millis(2999));
    clock.run_until_parked();
    view.update(cx, |root, _| assert!(root.list_message().is_none()));
    clock.advance_clock(std::time::Duration::from_millis(2));
    clock.run_until_parked();
    view.update(cx, |root, cx| {
        assert_eq!(
            root.list_message(),
            Some(crate::ui::sessions_list::UNAVAILABLE)
        );
        root.apply(snapshot(), cx);
        assert!(root.list_message().is_none());
    });
}
