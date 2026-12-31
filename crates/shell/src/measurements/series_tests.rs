//! Synthetic submissions, never a source of user measurements.
use super::*;
fn submit(series: &mut Series, tag: u64, t: Instant, step: f32) -> bool {
    series.submitted(tag, || Some(step), || t)
}

#[test]
fn only_the_painted_menu_and_distinct_steps_of_its_own_animation_count() {
    let start = Instant::now();
    let at = |ms| start + Duration::from_millis(ms);
    let mut s = Series::default();
    assert!(!s.submitted(0, || panic!(), || panic!()));
    s.begin(Action::Tools, start, 1);
    assert_eq!(s.marker("session-menu"), None);
    let tag = s.marker("tool-picker").unwrap();
    assert!(!s.submitted(0, || panic!(), || panic!()));
    assert!(!submit(&mut s, tag, at(13), 0.));
    assert!(s.book.report().is_empty());
    assert!(submit(&mut s, tag, at(27), 0.25));
    assert_eq!(s.book.report()[0].usual, 27);
    assert!(!s.submitted(tag, || Some(0.25), || panic!()));
    assert!(submit(&mut s, tag, at(61), 0.55));
    assert!(submit(&mut s, tag, at(80), 1.));
    assert!(!s.submitted(tag, || panic!(), || panic!()));
    let r = s.book.report().pop().unwrap();
    assert_eq!(
        (r.kind, r.count, r.usual, r.gap, r.slow),
        (Action::Tools, 1, 27, Some(34), None)
    );
}

#[test]
fn reopening_the_same_menu_cannot_reuse_a_stale_submission() {
    let start = Instant::now();
    let mut s = Series::default();
    s.begin(Action::Command, start, 1);
    let old = s.marker("ov-palette").unwrap();
    s.begin(Action::Command, start + Duration::from_millis(1161), 1);
    let new = s.marker("ov-palette").unwrap();
    assert_ne!(old, new);
    assert!(!s.submitted(old, || panic!(), || panic!()));
    assert!(submit(&mut s, new, start + Duration::from_millis(1179), 1.));
    let r = s.book.report().pop().unwrap();
    assert_eq!((r.count, r.usual, r.gap, r.holds), (1, 18, None, 0));
}

#[test]
fn a_real_slow_start_is_kept_and_hiding_does_not_lengthen_its_animation() {
    let start = Instant::now();
    let mut s = Series::default();
    s.begin(Action::Appearance, start, 1);
    let id = s.marker("style-window").unwrap();
    assert!(submit(&mut s, id, start + Duration::from_millis(2211), 0.5));
    s.cancel();
    assert!(!submit(&mut s, id, start + Duration::from_millis(4412), 1.));
    let r = s.book.report().pop().unwrap();
    assert_eq!((r.usual, r.gap, r.holds), (2211, None, 1));
}

#[test]
fn bounds_and_percentiles_survive_reload() {
    let mut book = Book::default();
    for t in 0..=128 {
        book.push(Action::SessionMenu, Sample(t, t, 0, 1));
    }
    let copy: Book = serde_json::from_slice(&serde_json::to_vec(&book).unwrap()).unwrap();
    let r = copy.report().pop().unwrap();
    assert_eq!(
        (r.days, r.count, r.usual, r.slow),
        ((1, 128), 128, 65, Some(122))
    );
}

#[test]
fn a_chat_receipt_has_no_drawn_steps_or_gaps() {
    let mut book = Book::default();
    book.chat_ready(1, Duration::from_millis(710));
    assert!(book.valid());
    let row = book.report().pop().unwrap();
    assert_eq!((row.usual, row.gap, row.holds), (710, None, 1));
    book.push(Action::ChatReady, Sample(1, 16, 0, 1));
    assert!(!book.valid());
}
