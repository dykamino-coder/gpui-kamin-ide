use super::super::{DEADLINE, PanelLoad};
use super::*;

fn asked(r: &mut Runtime<u8>, ids: &[&str], now: Instant) -> Vec<u64> {
    let ask = |id: &&str| {
        let token = r.request(id, "owner", None, false, now).unwrap();
        r.created(id, token, 1, now).unwrap();
        token
    };
    ids.iter().map(ask).collect()
}

fn nobody() -> HashSet<String> {
    HashSet::new()
}

#[test]
fn a_late_process_takes_no_page_away() {
    let (mut r, start) = (Runtime::default(), Instant::now());
    let tokens = asked(&mut r, &["a", "b"], start);
    assert!(r.stuck(&nobody(), start).is_empty());
    let late = start + STUCK - Duration::from_secs(1);
    assert!(r.overdue(late).is_empty(), "closing them would end it");
    assert!(r.stuck(&nobody(), late).is_empty());
    let waited = r.answered("a", tokens[0], late);
    assert_eq!(waited, Some(late - start));
    assert_eq!(r.answered("b", tokens[1], late), None, "told once");
    // Each page has its whole time from here.
    let end = late + DEADLINE;
    assert!(r.overdue(end - Duration::from_millis(1)).is_empty());
    assert_eq!(r.overdue(end).len(), 2);
}

#[test]
fn a_stuck_process_is_one_failure_of_all_pages_and_never_the_last_try() {
    let (mut r, mut now) = (Runtime::default(), Instant::now());
    let mut waits = Vec::new();
    for _ in 0..8 {
        asked(&mut r, &["a", "b"], now);
        let since = now;
        while r.stuck(&nobody(), now).is_empty() {
            now += Duration::from_secs(1);
        }
        waits.push((now - since).as_secs());
        for id in ["a", "b"] {
            let token = r.entries[id].incarnation;
            assert_eq!(r.ask_anew(id, token, now), Some(1));
            assert_eq!(r.panel_load(id), PanelLoad::Loading);
        }
        now += Duration::from_secs(1);
    }
    assert_eq!(waits, [60, 120, 240, 300, 300, 300, 300, 300]);
    assert!(r.entries["a"].accelerated, "its drawing has not failed");
}

#[test]
fn hidden_pages_do_not_start_it_anew_but_go_with_the_seen_ones() {
    let (mut r, start) = (Runtime::default(), Instant::now());
    asked(&mut r, &["hidden"], start);
    let hidden: HashSet<String> = ["hidden".to_string()].into();
    assert!(r.stuck(&hidden, start).is_empty());
    let later = start + STUCK * 9;
    assert!(r.stuck(&hidden, later).is_empty());
    asked(&mut r, &["seen"], later);
    assert!(r.stuck(&hidden, later).is_empty());
    assert_eq!(r.stuck(&hidden, later + STUCK).len(), 2);
}

#[test]
fn a_process_that_stays_behind_another_one_is_stuck_sooner() {
    let (mut r, start) = (Runtime::default(), Instant::now());
    let tokens = asked(&mut r, &["a", "b"], start);
    r.stuck(&nobody(), start);
    let came = start + Duration::from_secs(5);
    assert!(r.answered("a", tokens[0], came).is_some());
    assert!(r.stuck(&nobody(), came).is_empty());
    let end = came + STUCK_ALONE;
    assert!(
        r.stuck(&nobody(), end - Duration::from_secs(1)).is_empty(),
        "it may only be slower"
    );
    assert_eq!(r.stuck(&nobody(), end), [("b".to_string(), tokens[1])]);
}
