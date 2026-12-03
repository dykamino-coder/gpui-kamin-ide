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
    for _ in 0..130 {
        assert_eq!(click(), 0);
    }
    super::frame_input::painted(id, Some((750, 375)), (750, 375), 1.25);
    assert_eq!(
        QUEUE.with_borrow(|q| q.as_ref().unwrap().len()),
        1,
        "overflow cancels the whole series with capture lost"
    );
    super::frame_input::forget(id);
}
