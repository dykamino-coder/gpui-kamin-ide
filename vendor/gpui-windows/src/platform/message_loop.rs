//! KaminIDE patch: a click or a key does not wait behind a row of frames.
//!
//! Windows hands out posted messages before keys and clicks, whenever they came. A
//! frame that takes longer than one refresh of the display finds the next request
//! already posted, so while something moves the queue is never empty and a click
//! waits until the motion is over. A frame request therefore gives way to all that
//! came meanwhile. The order of the rest stays: what a click has started is done
//! before the next key.

use super::*;
use std::time::{Duration, Instant};
use windows::Win32::System::Threading::{
    GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL,
};

/// The frame is due all the same: moves of the mouse can come without an end.
const TURN: Duration = Duration::from_millis(8);

/// How many letters and moves may stand before a click when the turn is over.
const MOVES: usize = 8;

/// The messages of the window thread until it has to quit.
pub(super) fn run(platform: &WindowsPlatformInner) {
    let mut msg = MSG::default();
    // The other threads of a busy machine must not push the window aside in the
    // middle of a frame. It works in short pieces and sleeps between them.
    // SAFETY: the handle of the calling thread needs no closing.
    unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_ABOVE_NORMAL) }.log_err();
    // SAFETY: plain calls on the queue of this thread.
    while unsafe { GetMessageW(&mut msg, None, 0, 0) }.as_bool() {
        if msg.message == WM_GPUI_FRAME_REQUEST {
            let frames = before_the_frame(msg, take, |msg| platform.dispatch_message(msg));
            for frame in frames {
                platform.dispatch_message(&frame);
            }
        } else {
            platform.dispatch_message(&msg);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Kind {
    /// The letters of keys that are handled already.
    Letter,
    Posted,
    Input,
}

fn take(kind: Kind) -> Option<MSG> {
    let (first, last, kind) = match kind {
        Kind::Letter => (WM_CHAR, WM_DEADCHAR, PM_QS_POSTMESSAGE),
        Kind::Posted => (0, 0, PM_QS_POSTMESSAGE),
        Kind::Input => (0, 0, PM_QS_INPUT),
    };
    let mut msg = MSG::default();
    // SAFETY: as above.
    unsafe { PeekMessageW(&mut msg, None, first, last, PM_REMOVE | kind) }
        .as_bool()
        .then_some(msg)
}

/// Handles what waits beside `frame`. The frames to draw now, one of each window.
fn before_the_frame(
    frame: MSG,
    mut take: impl FnMut(Kind) -> Option<MSG>,
    mut dispatch: impl FnMut(&MSG),
) -> Vec<MSG> {
    let started = Instant::now();
    let mut frames = vec![frame];
    let mut asked = false;
    while started.elapsed() < TURN {
        let msg = take(Kind::Posted).or_else(|| {
            asked = true;
            take(Kind::Input)
        });
        let Some(msg) = msg else {
            break;
        };
        match msg.message {
            WM_GPUI_FRAME_REQUEST => frames.push(msg),
            WM_QUIT => {
                // The loop has to see it.
                unsafe { PostQuitMessage(msg.wParam.0 as i32) };
                return Vec::new();
            }
            _ => dispatch(&msg),
        }
    }
    // The posted work took the whole turn: a click must not wait for its end.
    if !asked {
        for _ in 0..MOVES {
            let Some(msg) = take(Kind::Letter).or_else(|| take(Kind::Input)) else {
                break;
            };
            dispatch(&msg);
            if !matches!(
                msg.message,
                WM_MOUSEMOVE | WM_NCMOUSEMOVE | WM_CHAR | WM_DEADCHAR
            ) {
                break;
            }
        }
    }
    frames
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::VecDeque;
    // `gpui::test` comes with the glob.
    use std::prelude::v1::test;

    const TASK: u32 = WM_GPUI_TASK_DISPATCHED_ON_MAIN_THREAD;

    fn msg(message: u32) -> MSG {
        MSG {
            message,
            ..Default::default()
        }
    }

    /// The queue as Windows keeps it: the posted part is handed out first.
    #[derive(Default)]
    struct Queue {
        posted: RefCell<VecDeque<u32>>,
        input: RefCell<VecDeque<u32>>,
        done: RefCell<Vec<u32>>,
    }

    impl Queue {
        fn frame(&self, on: impl Fn(&Self, u32)) -> usize {
            before_the_frame(
                msg(WM_GPUI_FRAME_REQUEST),
                |kind| {
                    let part = match kind {
                        Kind::Letter => {
                            let mut posted = self.posted.borrow_mut();
                            let at = posted.iter().position(|m| *m == WM_CHAR);
                            return at.and_then(|at| posted.remove(at)).map(msg);
                        }
                        Kind::Posted => &self.posted,
                        Kind::Input => &self.input,
                    };
                    part.borrow_mut().pop_front().map(msg)
                },
                |msg| {
                    self.done.borrow_mut().push(msg.message);
                    on(self, msg.message);
                },
            )
            .len()
        }
    }

    #[test]
    fn a_click_is_handled_before_the_frame_and_its_work_before_the_next_key() {
        let queue = Queue::default();
        queue.input.borrow_mut().extend([WM_LBUTTONUP, WM_KEYDOWN]);
        let frames = queue.frame(|queue, message| {
            if message == WM_LBUTTONUP {
                queue.posted.borrow_mut().push_back(TASK);
            }
        });
        assert_eq!(*queue.done.borrow(), [WM_LBUTTONUP, TASK, WM_KEYDOWN]);
        assert_eq!(frames, 1);
    }

    #[test]
    fn the_character_of_a_key_comes_before_the_click_after_it() {
        let queue = Queue::default();
        queue
            .input
            .borrow_mut()
            .extend([WM_KEYDOWN, WM_LBUTTONDOWN]);
        queue.frame(|queue, message| {
            if message == WM_KEYDOWN {
                queue.posted.borrow_mut().push_back(WM_CHAR);
            }
        });
        assert_eq!(*queue.done.borrow(), [WM_KEYDOWN, WM_CHAR, WM_LBUTTONDOWN]);
    }

    #[test]
    fn a_mouse_that_never_rests_does_not_stop_the_frames() {
        let queue = Queue::default();
        queue.input.borrow_mut().push_back(WM_MOUSEMOVE);
        let started = Instant::now();
        let frames = queue.frame(|queue, _| {
            std::thread::sleep(Duration::from_millis(1));
            queue.input.borrow_mut().push_back(WM_MOUSEMOVE);
        });
        assert_eq!(frames, 1);
        assert!(started.elapsed() < Duration::from_millis(500));
    }

    #[test]
    fn posted_work_without_an_end_does_not_stop_a_click_or_overtake_a_letter() {
        let queue = Queue::default();
        queue.posted.borrow_mut().extend([TASK; 40]);
        queue.posted.borrow_mut().push_back(WM_CHAR);
        queue
            .input
            .borrow_mut()
            .extend([WM_MOUSEMOVE, WM_LBUTTONDOWN, WM_KEYDOWN]);
        queue.frame(|_, message| {
            if message == TASK {
                std::thread::sleep(Duration::from_millis(3));
            }
        });
        let done = queue.done.borrow();
        assert!(done.ends_with(&[TASK, WM_CHAR, WM_MOUSEMOVE, WM_LBUTTONDOWN]));
        assert_eq!(*queue.input.borrow(), [WM_KEYDOWN]);
    }

    #[test]
    fn each_window_keeps_its_frame() {
        let queue = Queue::default();
        queue
            .posted
            .borrow_mut()
            .extend([WM_GPUI_FRAME_REQUEST, TASK]);
        assert_eq!(queue.frame(|_, _| {}), 2);
        assert_eq!(*queue.done.borrow(), [TASK]);
    }

    #[test]
    fn the_end_of_the_program_is_not_swallowed() {
        let quits = RefCell::new(VecDeque::from([WM_QUIT]));
        let frames = before_the_frame(
            msg(WM_GPUI_FRAME_REQUEST),
            |_| quits.borrow_mut().pop_front().map(msg),
            |_| panic!("nothing is handled after it"),
        );
        assert!(frames.is_empty());
        let mut next = MSG::default();
        assert!(unsafe { PeekMessageW(&mut next, None, 0, 0, PM_REMOVE) }.as_bool());
        assert_eq!(next.message, WM_QUIT);
    }
}
