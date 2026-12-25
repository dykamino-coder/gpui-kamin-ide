//! Политика истечения и владение сроком: без ожиданий по настенным часам.
use super::*;

#[test]
fn delayed_timestamp_does_not_charge_elapsed_time_twice() {
    let timer = ToastTimer::default();
    assert_eq!(timer.update(2000, None), (6000, false));
    assert_eq!(timer.update(1000, None), (6000, false));
    assert_eq!(timer.update(3000, None), (5000, false));
    assert_eq!(timer.update(7999, None), (1, false));
    assert_eq!(timer.update(8000, None), (0, false));
}

#[test]
fn hover_pauses_and_leave_restores_two_seconds() {
    let timer = ToastTimer::default();
    assert_eq!(timer.update(7900, Some((false, true))), (100, true));
    assert_eq!(timer.update(30000, None), (100, true));
    assert_eq!(timer.update(30000, Some((false, false))), (2000, false));
    assert_eq!(timer.update(31999, None), (1, false));
    assert_eq!(timer.update(32000, None), (0, false));
}

#[test]
fn keyboard_focus_and_hover_share_one_pause() {
    let timer = ToastTimer::default();
    timer.update(7000, Some((true, true)));
    timer.update(8000, Some((false, true)));
    timer.update(9000, Some((false, false)));
    assert_eq!(timer.update(50000, None), (1000, true));
    assert_eq!(timer.update(50000, Some((true, false))), (2000, false));
    assert_eq!(timer.update(52000, None), (0, false));
}

#[test]
fn errors_and_explicit_sticky_notifications_never_expire() {
    for timer in [
        ToastTimer::new(false, "error", 10),
        ToastTimer::new(true, "info", 10),
    ] {
        assert!(timer.persistent());
        assert_eq!(timer.update(u32::MAX, None), (10, false));
        assert!(!timer.expired());
    }
}

#[test]
fn queued_expiration_is_cancelled_by_interaction() {
    let timer = ToastTimer::new(false, "info", 1);
    assert_eq!(timer.update(1, None), (0, false));
    assert_eq!(timer.update(2, Some((false, true))), (0, true));
    assert_eq!(timer.update(3, Some((false, false))), (2000, false));
}

#[test]
fn interaction_cancels_deadline_and_last_leave_rearms_it() {
    let timer = Arc::new(ToastTimer::new(false, "info", u32::MAX));
    timer.arm(|_| panic!("the test's distant deadline must not expire"));
    let deadline = &timer.expiry.get().unwrap().deadline;
    assert!(deadline.scheduled());
    assert!(timer.running());
    timer.set_hovered(true);
    assert!(!deadline.scheduled());
    assert!(!timer.running(), "paused progress does not request a frame");
    timer.set_focused(true);
    timer.set_hovered(false);
    assert!(!deadline.scheduled(), "keyboard focus still pauses expiry");
    timer.set_focused(false);
    assert!(deadline.scheduled());
    assert!(timer.running(), "leaving resumes progress frames");
    timer.closing.store(true, Ordering::Relaxed);
    timer.cancel_expiry();
    assert!(!deadline.scheduled());
    assert!(!timer.running());
}

#[test]
fn persistent_toast_never_arms_and_removed_toast_releases_callback() {
    let error = Arc::new(ToastTimer::new(false, "error", u32::MAX));
    error.arm(|_| panic!("errors do not expire"));
    assert!(!error.expiry.get().unwrap().deadline.scheduled());

    let capture = Arc::new(());
    let retained = capture.clone();
    let timer = Arc::new(ToastTimer::new(false, "info", u32::MAX));
    timer.arm(move |_| {
        let _ = &retained;
    });
    let weak = Arc::downgrade(&timer);
    assert_eq!(Arc::strong_count(&capture), 2);
    drop(timer);
    assert!(weak.upgrade().is_none());
    assert_eq!(Arc::strong_count(&capture), 1);
}
