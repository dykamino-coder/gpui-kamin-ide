//! Показ вью: сохранённый кадр или фон до свежего. Оба хранилища кадров зовут
//! один и тот же `frame`, поэтому случаи общие для GPU и software.
use super::*;

const VIEW: &str = "customize";

fn at(start: Instant, ms: u64) -> Instant {
    start + Duration::from_millis(ms)
}

#[test]
fn a_view_that_missed_nothing_keeps_its_saved_frame() {
    let mut reveals = Reveals::default();
    assert_eq!(reveals.shown(VIEW, Instant::now()), None);
    assert!(!reveals.waits(VIEW));
    assert_eq!(
        reveals.totals,
        Totals {
            shown: 1,
            outdated: 0,
            expired: 0
        }
    );
}

#[test]
fn a_view_that_missed_something_waits_for_the_frame_after_the_answer() {
    let mut reveals = Reveals::default();
    let start = Instant::now();
    reveals.outdated(VIEW);
    assert!(!reveals.waits(VIEW), "nothing to wait for off screen");
    let number = reveals.shown(VIEW, start).expect("outdated");
    assert!(reveals.waits(VIEW));
    // Chromium's first frame can come before the page knows it is visible.
    assert_eq!(reveals.frame(VIEW, at(start, 10)), None);
    assert!(reveals.waits(VIEW));
    assert!(reveals.answered(VIEW, number));
    assert!(!reveals.answered(VIEW, number), "one frame is asked for");
    assert!(reveals.waits(VIEW), "the answer itself draws nothing");
    assert_eq!(
        reveals.frame(VIEW, at(start, 40)),
        Some(Duration::from_millis(40))
    );
    assert!(!reveals.waits(VIEW));
    // What it missed is on screen now: the next show has nothing to wait for.
    assert_eq!(reveals.shown(VIEW, at(start, 90)), None);
}

#[test]
fn an_answer_to_an_earlier_show_does_not_count() {
    let mut reveals = Reveals::default();
    let start = Instant::now();
    reveals.outdated(VIEW);
    let first = reveals.shown(VIEW, start).expect("outdated");
    reveals.hidden(VIEW);
    assert!(!reveals.waits(VIEW));
    // Hidden before it drew: it still has not shown what it missed.
    let second = reveals.shown(VIEW, at(start, 20)).expect("still outdated");
    assert_ne!(first, second);
    assert!(!reveals.answered(VIEW, first));
    assert_eq!(reveals.frame(VIEW, at(start, 30)), None);
    assert!(!reveals.expire(VIEW, first), "nor does its limit");
    assert!(reveals.waits(VIEW));
    assert!(reveals.answered(VIEW, second));
    assert!(reveals.frame(VIEW, at(start, 40)).is_some());
}

#[test]
fn a_page_that_never_answers_is_shown_at_the_limit_and_counted() {
    let mut reveals = Reveals::default();
    reveals.outdated(VIEW);
    let number = reveals.shown(VIEW, Instant::now()).expect("outdated");
    assert!(reveals.expire(VIEW, number));
    assert!(!reveals.waits(VIEW));
    assert!(!reveals.expire(VIEW, number));
    assert_eq!(
        reveals.totals,
        Totals {
            shown: 1,
            outdated: 1,
            expired: 1
        }
    );
}

#[test]
fn a_limit_after_the_fresh_frame_counts_nothing() {
    let mut reveals = Reveals::default();
    let start = Instant::now();
    reveals.outdated(VIEW);
    let number = reveals.shown(VIEW, start).expect("outdated");
    reveals.answered(VIEW, number);
    reveals.frame(VIEW, at(start, 30));
    assert!(!reveals.expire(VIEW, number));
    assert_eq!(reveals.totals.expired, 0);
}

#[test]
fn views_do_not_wait_for_each_other() {
    let mut reveals = Reveals::default();
    let start = Instant::now();
    reveals.outdated(VIEW);
    let number = reveals.shown(VIEW, start).expect("outdated");
    assert_eq!(reveals.shown("chat", start), None);
    assert!(!reveals.waits("chat"));
    assert!(!reveals.answered("chat", number));
    assert_eq!(reveals.frame("chat", at(start, 5)), None);
    assert!(reveals.waits(VIEW));
}
