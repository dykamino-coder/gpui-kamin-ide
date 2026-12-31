//! Independent clocks, one creation, no timeout of a live network request.
use super::*;

fn start(r: &mut Runtime<()>, id: &str, now: Instant) -> u64 {
    let token = r.request(id, id, None, false, now).unwrap();
    r.created(id, token, (), now).unwrap();
    token
}

#[test]
fn a_neighbour_can_neither_spend_nor_extend_my_wait() {
    let mut r = Runtime::default();
    let at = Instant::now();
    let a = start(&mut r, "a", at);
    for i in 1..=6 {
        let now = at + Duration::from_secs(15 * i);
        let peer = start(&mut r, "peer", now);
        r.answered("peer", peer, now);
        r.dispose("peer");
    }
    let b = start(&mut r, "b", at + DEADLINE);
    assert_eq!(r.overdue(at + DEADLINE), [("a".into(), a)]);
    let minute = at + DEADLINE + Duration::from_secs(60);
    r.proof("b", b, true, true, minute);
    assert_eq!(r.panel_load("b"), PanelLoad::Ready);
    assert_eq!(r.overdue(minute), [("a".into(), a)]);
}

#[test]
fn creation_in_cef_cannot_be_queued_twice() {
    let mut r = Runtime::default();
    let now = Instant::now();
    let token = r.request("a", "a", None, false, now).unwrap();
    for i in 1..=60 {
        let later = now + Duration::from_secs(60 * i);
        assert!(r.overdue(later).is_empty());
        assert!(r.request("a", "a", None, false, later).is_none());
    }
    let created = now + Duration::from_secs(3600);
    r.created("a", token, (), created).unwrap();
    assert_eq!(r.entries["a"].end(), Some(created + DEADLINE));
}

#[test]
fn progress_between_scan_and_failure_cancels_expiration_even_if_paint_is_first() {
    let mut r = Runtime::default();
    let now = Instant::now();
    let token = start(&mut r, "a", now);
    let due = now + DEADLINE;
    assert_eq!(r.overdue(due), [("a".into(), token)]);
    r.proof("a", token, false, true, due);
    assert_eq!(r.entries["a"].end(), Some(due + DEADLINE));
    r.proof("a", token, false, true, due + Duration::from_secs(1));
    assert_eq!(r.entries["a"].end(), Some(due + DEADLINE));
    r.proof("a", token, true, false, due + DEADLINE);
    assert_eq!(r.entries["a"].end(), None);
}

#[test]
fn no_network_deadline_or_second_cover_for_a_slow_site() {
    let mut r = Runtime::default();
    let now = Instant::now();
    let token = start(&mut r, "a", now);
    r.target("a", "https://example.org/");
    r.proof("a", token, false, true, now);
    assert_eq!(
        r.panel_load("a"),
        PanelLoad::Loading,
        "blank CEF background"
    );
    assert!(r.overdue(now + DEADLINE * 50).is_empty());
    r.navigating("a", token, "https://example.org/", now);
    assert!(r.overdue(now + DEADLINE * 50).is_empty());
    assert_eq!(r.panel_load("a"), PanelLoad::Loading);
    r.proof("a", token, false, true, now);
    assert_eq!(r.panel_load("a"), PanelLoad::Ready);
    r.navigating("a", token, "https://example.org/next", now);
    assert_eq!(r.panel_load("a"), PanelLoad::Ready);
    assert!(r.overdue(now + DEADLINE * 50).is_empty());
}

#[test]
fn navigation_after_a_recovery_does_not_revive_the_card() {
    let mut r = Runtime::default();
    let mut now = Instant::now();
    for _ in 0..3 {
        let token = start(&mut r, "a", now);
        r.failure("a", token, now);
        now = r.entries["a"].retry_at;
    }
    let token = start(&mut r, "a", now);
    assert_eq!(r.panel_load("a"), PanelLoad::Failed);
    r.proof("a", token, true, true, now);
    r.navigating("a", token, "https://kamin.localhost/new", now);
    assert_eq!(r.panel_load("a"), PanelLoad::Loading);
}

#[test]
fn one_root_draw_for_a_same_tile_frame_removing_a_sign_or_a_card() {
    let mut r = Runtime::default();
    let mut now = Instant::now();
    for id in ["browser", "panel", "retry"] {
        if id == "retry" {
            for _ in 0..3 {
                let token = start(&mut r, id, now);
                r.failure(id, token, now);
                now = r.entries[id].retry_at;
            }
        }
        let token = start(&mut r, id, now);
        let url = if id == "browser" {
            "https://example.org/"
        } else {
            "https://kamin.localhost/view"
        };
        r.target(id, url);
        assert!(!r.painted(id, token, now), "background");
        r.navigating(id, token, url, now);
        if id != "browser" {
            r.proof(id, token, true, false, now);
        }
        assert_eq!(
            r.panel_load(id),
            if id == "retry" {
                PanelLoad::Failed
            } else {
                PanelLoad::Loading
            }
        );
        assert!(!r.painted(id, token + 1, now));
        assert!(r.painted(id, token, now));
        assert_eq!(r.panel_load(id), PanelLoad::Ready);
        assert!(!r.painted(id, token, now));
    }
}
