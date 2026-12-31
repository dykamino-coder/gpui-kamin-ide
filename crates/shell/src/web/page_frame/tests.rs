use super::*;

#[test]
fn pending_views_are_taken_once() {
    arrived("page-frame-test-a");
    arrived("page-frame-test-a");
    let (taken, _) = take_pending();
    assert_eq!(
        taken
            .iter()
            .filter(|id| id.as_str() == "page-frame-test-a")
            .count(),
        1
    );
    assert!(!take_pending().0.iter().any(|id| id == "page-frame-test-a"));
}

#[test]
fn a_view_not_painted_one_to_one_is_forgotten() {
    painted("page-frame-test-b", None, (10, 10));
    assert!(
        PAINTED
            .lock()
            .is_ok_and(|p| !p.contains_key("page-frame-test-b"))
    );
}

#[test]
fn only_the_first_new_frame_from_the_keyboard_owner_can_interrupt() {
    let mut pending = Pending::default();
    let at = Instant::now();
    assert!(!pending.arrive("chat", at));
    pending.typed("chat", at);
    assert!(!pending.take().1, "already pending before the key");
    assert!(!pending.arrive("other", at));
    assert!(!pending.take().1);
    assert!(pending.arrive("chat", at));
    assert!(!pending.arrive("chat", at));
    assert!(pending.take().1);
    assert!(!pending.take().1);
    for i in 1..=100 {
        let now = at + QUIET / 2 * i;
        pending.typed("chat", now);
        assert!(!pending.arrive("chat", now));
        assert!(!pending.take().1);
    }
    let next = at + QUIET * 51;
    pending.typed("chat", next);
    assert!(pending.arrive("chat", next));
}

#[test]
fn focus_loss_cancels_the_hint_but_keeps_the_frame() {
    let mut pending = Pending::default();
    let at = Instant::now();
    pending.typed("chat", at);
    pending.blur("other");
    assert!(pending.arrive("chat", at));
    pending.blur("chat");
    assert_eq!(pending.take(), (vec!["chat".to_owned()], false));
    pending.typed("other", at);
    assert!(!pending.arrive("chat", at));
    assert!(!pending.arrive("other", at + QUIET));
    assert!(!pending.take().1);
}

#[test]
fn arrivals_inside_a_batch_leave_a_turn_for_input_before_the_next_copy() {
    let (signal, bell) = smol::channel::bounded(1);
    let (tick, timer) = smol::channel::bounded(1);
    let mut pending = Pending::default();
    let at = Instant::now();
    pending.typed("chat", at);
    let mut pump = pin!(async {
        // The first batch is copying when CEF delivers both new frames.
        assert!(pending.arrive("chat", at));
        signal.try_send(()).unwrap();
        assert!(!pending.arrive("other", at));
        rest(async { timer.recv().await.unwrap() }, &bell).await;
        pending.take()
    });
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(pump.as_mut().poll(&mut cx).is_pending());
    assert!(bell.is_empty());
    tick.try_send(()).unwrap();
    let Poll::Ready((mut views, first)) = pump.as_mut().poll(&mut cx) else {
        panic!("the regular pause ended");
    };
    views.sort();
    assert_eq!(views, ["chat", "other"]);
    assert!(first, "skip the background slot after yielding");
}

#[test]
fn a_frame_during_sleep_still_interrupts_the_pause() {
    let (signal, bell) = smol::channel::bounded(1);
    let mut pause = pin!(rest(std::future::pending(), &bell));
    let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(pause.as_mut().poll(&mut cx).is_pending());
    signal.try_send(()).unwrap();
    assert!(pause.as_mut().poll(&mut cx).is_ready());
}
