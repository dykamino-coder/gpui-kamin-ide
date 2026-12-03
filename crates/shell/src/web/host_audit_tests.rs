//! Проверка позиционного ввода без CEF: очередь перехватывается до FFI.
//! Тот же тест со швом очереди проверяет прежний маршрут input::click.

use std::cell::RefCell;

type Job = Box<dyn FnOnce() + Send>;
thread_local! { static QUEUE: RefCell<Option<Vec<Job>>> = const { RefCell::new(None) }; }

pub(super) fn capture(job: Job) -> Option<Job> {
    QUEUE.with_borrow_mut(|queue| match queue {
        Some(queue) => {
            queue.push(job);
            None
        }
        None => Some(job),
    })
}

#[test]
fn host_audit_pointer_tracks_frame_generation() {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            QUEUE.with_borrow_mut(|q| *q = None);
        }
    }
    let _reset = Reset;
    QUEUE.with_borrow_mut(|q| *q = Some(Vec::new()));
    let id = "host-audit-pointer";
    let click = || {
        QUEUE.with_borrow_mut(|q| q.as_mut().unwrap().clear());
        super::input::click(id, 40., 30., gpui::MouseButton::Left, false, 1, 0);
        QUEUE.with_borrow(|q| q.as_ref().unwrap().len())
    };
    super::browsers::resize(id, 400, 300, 1.25);
    assert_eq!(click(), 0, "no shown frame must not accept a click");
    super::frame_input::painted(id, Some((250, 375)), (500, 375), 1.25);
    assert_eq!(click(), 0, "stretched or edge-filled old frame");
    super::frame_input::painted(id, Some((500, 375)), (500, 375), 1.25);
    assert_eq!(
        QUEUE.with_borrow(|q| q.as_ref().unwrap().len()),
        2,
        "deferred clicks resume on the agreed frame"
    );
    assert_eq!(click(), 1, "matching frame at fractional DPI");
    assert!(
        super::frame_input::deadline(id).is_none(),
        "current frame adds zero timer wait"
    );
    let old = super::frame_input::token(id).unwrap();
    super::browsers::resize(id, 480, 300, 1.25);
    assert_ne!(
        super::frame_input::token(id),
        Some(old),
        "queued input is invalidated"
    );
    assert_eq!(click(), 0);
    super::frame_input::painted(id, Some((600, 375)), (600, 375), 1.25);
    assert_eq!(click(), 1);
    super::browsers::resize(id, 520, 300, 1.25);
    assert_eq!(click(), 0);
    super::browsers::resize(id, 560, 300, 1.25);
    super::frame_input::painted(id, Some((700, 375)), (700, 375), 1.25);
    assert_eq!(
        QUEUE.with_borrow(|q| q.as_ref().unwrap().len()),
        1,
        "another resize cancels coordinates from the previous viewport"
    );
    super::frame_input::forget(id);
    super::browsers::resize(id, 400, 300, 1.25);
    super::frame_input::painted(id, Some((500, 375)), (500, 375), 1.25);
    assert_ne!(
        super::frame_input::token(id),
        Some(old),
        "recreated id has a new generation"
    );
    super::browsers::resize(id, 600, 300, 1.25);
    let dropped = super::frame_input::DROPPED.load(std::sync::atomic::Ordering::Relaxed);
    for index in 0..130 {
        assert_eq!(
            click(),
            usize::from(index == 128),
            "only overflow posts capture lost"
        );
    }
    super::frame_input::painted(id, Some((750, 375)), (750, 375), 1.25);
    assert_eq!(
        QUEUE.with_borrow(|q| q.as_ref().unwrap().len()),
        0,
        "cancelled input is never replayed after overflow"
    );
    assert_eq!(
        super::frame_input::DROPPED.load(std::sync::atomic::Ordering::Relaxed) - dropped,
        130
    );
    super::browsers::resize(id, 640, 300, 1.25);
    assert_eq!(click(), 0);
    let deadline = super::frame_input::deadline(id).unwrap();
    assert_eq!(super::frame_input::MAX_WAIT.as_millis(), 100);
    super::frame_input::expire(id, deadline, deadline - std::time::Duration::from_millis(1));
    assert_eq!(super::frame_input::deadline(id), Some(deadline));
    super::frame_input::expire(id, deadline, deadline);
    assert!(super::frame_input::deadline(id).is_none());
    assert_eq!(
        super::frame_input::DROPPED.load(std::sync::atomic::Ordering::Relaxed) - dropped,
        131
    );
    assert_eq!(
        QUEUE.with_borrow(|q| q.as_ref().unwrap().len()),
        1,
        "timeout releases capture without another paint"
    );
    let (tx, rx) = std::sync::mpsc::channel();
    let start = std::time::Instant::now();
    super::frame_input_timer::schedule(start + super::frame_input::MAX_WAIT, move || {
        tx.send(std::time::Instant::now()).unwrap();
    });
    let elapsed = rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap() - start;
    assert!(
        elapsed >= super::frame_input::MAX_WAIT,
        "timer must not expire early"
    );
    eprintln!(
        "host_audit frame input: current-frame added wait=0ms; eligibility limit=100ms; timer observed={:.3}ms (includes OS scheduling)",
        elapsed.as_secs_f64() * 1000.
    );
    super::frame_input::forget(id);
}
