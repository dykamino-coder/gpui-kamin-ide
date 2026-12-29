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
fn store_display_slow_start_is_a_wait_not_an_error(cx: &mut TestAppContext) {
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
        let failed = |error: &str| ShellEvent::SessionListFailed(error.into());
        assert_eq!(root.list_message(), Some("Loading sessions…"));
        root.apply(failed("request timeout: kamin:sessions:list"), cx);
        assert_eq!(root.list_message(), Some("Loading sessions…"));
        root.apply(failed("STORE_UNAVAILABLE"), cx);
        assert!(root.list_message().unwrap().contains("in use by another"));
        root.apply(snapshot(), cx);
        assert!(root.list_message().is_none());
    });
}

fn check_retry(cx: &mut TestAppContext, failed: ShellEvent, has_rows: bool) {
    cx.update(gpui_component::init);
    let clock = cx.background_executor.clone();
    let (tx, rx) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    view.update(cx, |root, cx| {
        if has_rows {
            root.apply(snapshot(), cx);
            root.wait_for_session_list();
        }
        root.ws_connected = true;
        root.apply(failed.clone(), cx);
        root.apply(failed, cx);
    });
    clock.run_until_parked();
    clock.advance_clock(std::time::Duration::from_millis(201));
    clock.run_until_parked();
    let retries = || {
        std::iter::from_fn(|| rx.try_recv().ok())
            .filter(|ev| matches!(ev, ShellEvent::SessionListRetry(..)))
            .count()
    };
    assert_eq!(retries(), 1);
    view.update(cx, |root, cx| {
        assert!(root.list_message().is_some());
        assert_eq!(root.visible_list().is_some(), has_rows);
        root.apply(snapshot(), cx);
        assert!(!root.session_select.store.waiting);
    });
    clock.advance_clock(std::time::Duration::from_secs(7));
    clock.run_until_parked();
    assert_eq!(retries(), 0);
}
#[gpui::test]
fn list_retry_after_timeout_preserves_rows(cx: &mut TestAppContext) {
    check_retry(
        cx,
        ShellEvent::SessionListFailed("request timeout: kamin:sessions:list".into()),
        true,
    )
}
#[gpui::test]
fn list_retry_after_invalid_snapshot(cx: &mut TestAppContext) {
    check_retry(cx, ShellEvent::Sessions(json!({"sessions":false})), false)
}

#[test]
fn list_retry_backs_off_and_supersedes_an_inflight_request() {
    let mut store = Store::default();
    for ms in [200, 400, 800, 1600, 3200, 6400, 6400] {
        let (id, delay) = store.retry.schedule().unwrap();
        assert_eq!(delay.as_millis(), ms);
        assert!(store.retry.schedule().is_none());
        assert!(store.retry.finish(id));
    }
    let (stale, _) = store.retry.schedule().unwrap();
    store.ready();
    let (next, delay) = store.retry.schedule().unwrap();
    assert_eq!(delay.as_millis(), 200);
    assert!(!store.retry.finish(stale));
    assert!(store.retry.current(next));
}

#[gpui::test]
fn list_retry_cancels_a_sleep_on_disconnect_and_on_broadcast(cx: &mut TestAppContext) {
    cx.update(gpui_component::init);
    let clock = cx.background_executor.clone();
    let (tx, rx) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    for end in [ShellEvent::WsDisconnected, snapshot()] {
        view.update(cx, |root, cx| {
            root.wait_for_session_list();
            root.ws_connected = true;
            root.apply(ShellEvent::SessionListFailed("timeout".into()), cx);
            root.apply(end, cx);
        });
        clock.run_until_parked();
        clock.advance_clock(std::time::Duration::from_millis(300));
        clock.run_until_parked();
        assert!(
            !std::iter::from_fn(|| rx.try_recv().ok())
                .any(|e| matches!(e, ShellEvent::SessionListRetry(..)))
        );
    }
}
