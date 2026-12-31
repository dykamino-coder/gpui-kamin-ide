//! Автомат проверяется часами теста: поздние callbacks, бюджет и готовность без sleep.
use super::*;

#[test]
fn host_audit_runtime_late_creation_and_same_backend_callbacks_are_obsolete() {
    let mut runtime = Runtime::default();
    let now = Instant::now();
    let old = runtime.request("a", "owner", Some(1), false, now).unwrap();
    runtime.suspend("a");
    let new = runtime.request("a", "owner", Some(1), false, now).unwrap();
    assert_eq!(runtime.created("a", old, 11, now), Err(11));
    assert!(!runtime.current("a", old));
    assert!(runtime.created("a", new, 22, now).is_ok());
    runtime.proof("a", old, true, true, now);
    assert_eq!(runtime.entries["a"].phase, Phase::Loading);
}

#[test]
fn host_audit_runtime_requested_timeout_and_crashes_share_finite_local_budget() {
    let mut r = Runtime::default();
    let mut now = Instant::now();
    let neighbor = r.request("b", "b-owner", Some(1), false, now).unwrap();
    r.created("b", neighbor, 2, now).unwrap();
    r.proof("b", neighbor, true, true, now);
    for attempt in 0..3 {
        let token = r.request("a", "a-owner", Some(1), false, now).unwrap();
        assert_eq!(r.panel_load("a"), PanelLoad::Loading);
        r.created("a", token, 1, now).unwrap();
        r.answered("a", token, now);
        now += DEADLINE * (1 << attempt);
        assert!(r.overdue(now).contains(&("a".into(), token)));
        r.failure("a", token, now);
        assert_eq!(r.panel_load("b"), PanelLoad::Ready);
        assert_eq!(
            r.panel_load("a"),
            if attempt < 2 {
                PanelLoad::Loading
            } else {
                PanelLoad::Failed
            }
        );
        assert_eq!(
            r.entries["a"].phase,
            if attempt < 2 {
                Phase::Retry
            } else {
                Phase::Failed
            }
        );
        assert!(r.request("a", "a-owner", Some(1), false, now).is_none());
        now += Duration::from_secs(3);
    }
    assert!(r.request("a", "a-owner", Some(1), false, now).is_none());
    r.dispose("a"); // RetryView explicitly ends the failed generation.
    assert_eq!(r.panel_load("a"), PanelLoad::Untracked);
    let manual = r.request("a", "a-owner", Some(1), false, now).unwrap();
    r.created("a", manual, 3, now).unwrap();
    r.proof("a", manual, true, true, now);
    assert_eq!(r.entries["a"].phase, Phase::Ready);
    assert_eq!(r.entries["b"].phase, Phase::Ready);
    assert!(r.entries["b"].accelerated);
    assert_eq!(r.entries["b"].browser, Some(2));
}

#[test]
fn host_audit_runtime_html_is_not_readiness_and_initial_revision_is_consumed() {
    let mut r = Runtime::default();
    let now = Instant::now();
    let token = r.request("a", "owner", Some(7), false, now).unwrap();
    r.created("a", token, (), now).unwrap();
    assert!(!r.changed("a", Some(7), now));
    r.proof("a", token, true, false, now);
    assert_eq!(r.entries["a"].phase, Phase::Loading);
    assert_eq!(r.overdue(now + DEADLINE), vec![("a".into(), token)]);
    r.proof("a", token, false, true, now);
    assert_eq!(r.entries["a"].phase, Phase::Ready);
    assert!(r.changed("a", Some(8), now));
    assert_eq!(r.entries["a"].phase, Phase::Ready);
    assert_eq!(r.entries["a"].revision, Some(7));
    assert!(r.entries["a"].js);
}

#[test]
fn host_audit_early_proofs_are_preserved_when_create_callback_arrives() {
    let mut r = Runtime::default();
    let now = Instant::now();
    let token = r.request("early", "owner", Some(1), false, now).unwrap();
    r.proof("early", token, true, true, now);
    r.created("early", token, (), now).unwrap();
    assert_eq!(r.entries["early"].phase, Phase::Ready);
}

#[test]
fn host_audit_external_readiness_uses_load_and_frame_but_internal_needs_transport() {
    let mut r = Runtime::default();
    let now = Instant::now();
    let token = r.request("browser", "browser", None, false, now).unwrap();
    r.created("browser", token, (), now).unwrap();
    r.navigating("browser", token, "https://example.org/", now);
    r.proof("browser", token, false, true, now);
    r.loaded("browser", token, now);
    assert_eq!(r.entries["browser"].phase, Phase::Ready);
    r.navigating("browser", token, "http://kamin.localhost/panel", now);
    r.proof("browser", token, false, true, now);
    r.loaded("browser", token, now);
    assert_eq!(r.entries["browser"].phase, Phase::Loading);
    r.proof("browser", token, true, false, now);
    assert_eq!(r.entries["browser"].phase, Phase::Ready);
    r.suspend("browser");
    let new = r.request("browser", "browser", None, false, now).unwrap();
    r.created("browser", new, (), now).unwrap();
    r.navigating("browser", new, "https://example.org/", now);
    r.loaded("browser", token, now);
    assert!(!r.entries["browser"].js);
}

#[test]
fn sleeping_chat_keeps_its_renderer_but_a_visible_neighbor_can_time_out() {
    let mut r = Runtime::default();
    let now = Instant::now();
    let chat = r.request("chat", "a", None, false, now).unwrap();
    r.created("chat", chat, 1, now).unwrap();
    r.proof("chat", chat, true, false, now);
    let other = r.request("other", "b", None, false, now).unwrap();
    r.created("other", other, 2, now).unwrap();
    r.answered("other", other, now);
    let pending = r.request("pending", "c", None, false, now).unwrap();
    let later = now + DEADLINE * 5;
    r.defer_sleeping(&["chat".into(), "pending".into()].into(), later);
    let overdue = r.overdue(later);
    assert!(overdue.contains(&("other".into(), other)));
    // Its process is not up: that is not its own failure.
    assert!(!overdue.contains(&("pending".into(), pending)));
    assert!(!overdue.contains(&("chat".into(), chat)));
    assert_eq!(r.overdue(later + DEADLINE), [("other".into(), other)]);
    r.proof("chat", chat, false, true, later + DEADLINE);
    assert_eq!(r.panel_load("chat"), PanelLoad::Ready);
    assert_eq!(r.entries["chat"].browser, Some(1));
}
