//! KaminIDE patch: observe successful submissions on one window's render thread.
//! No capture, readback, extra timer or request for a frame.

use std::cell::Cell;
use windows::Win32::Foundation::{DXGI_STATUS_OCCLUDED, S_OK};

/// A covered window interrupted measurement, even if the DXGI call succeeded.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Presentation {
    /// The submitted scene carries this opaque marker (zero when absent).
    Queued(u64),
    Occluded,
}

#[derive(Clone, Copy)]
struct Observer {
    window: isize,
    interval: u64,
    blocked: u8,
    notify: fn(Presentation),
}

thread_local! {
    static OBSERVER: Cell<Option<Observer>> = const { Cell::new(None) };
}

/// Notify after DXGI accepts a frame for this HWND or reports it occluded.
/// This says nothing about scanout. Do not re-enter the renderer here.
pub fn observe_presentations(window: isize, notify: fn(Presentation)) {
    OBSERVER.set((window != 0).then_some(Observer {
        window,
        notify,
        interval: 0,
        blocked: 0,
    }));
}

/// Monotonic identity of the current visible, active interval. A fast
/// minimize/restore may be coalesced into no GPUI visibility change.
pub fn presentation_interval() -> Option<u64> {
    let observer = OBSERVER.get()?;
    (observer.blocked == 0).then_some(observer.interval)
}

/// Called before a restore can draw, including during a reentrant window
/// procedure. Only touch a thread-local value, never the application.
#[inline]
pub(crate) fn notice(window: isize, message: u32, param: usize) {
    use windows::Win32::UI::WindowsAndMessaging::{
        SIZE_MAXIMIZED, SIZE_MINIMIZED, SIZE_RESTORED, WM_ACTIVATE, WM_SHOWWINDOW, WM_SIZE,
    };
    let (flag, block) = match message {
        WM_SHOWWINDOW => (1, param == 0),
        WM_ACTIVATE => (2, param as u16 == 0),
        WM_SIZE => match param as u32 {
            SIZE_MINIMIZED => (4, true),
            SIZE_RESTORED | SIZE_MAXIMIZED => (4, false),
            _ => return,
        },
        _ => return,
    };
    if let Some(mut observer) = OBSERVER.get()
        && observer.window == window
    {
        if block {
            observer.interval = observer.interval.wrapping_add(1);
            observer.blocked |= flag;
        } else {
            observer.blocked &= !flag;
        }
        OBSERVER.set(Some(observer));
    }
}

pub(crate) fn submitted(window: isize, result: windows::core::HRESULT, marker: u64) {
    if let Some(observer) = OBSERVER.get()
        && observer.window == window
    {
        match result {
            S_OK => (observer.notify)(Presentation::Queued(marker)),
            DXGI_STATUS_OCCLUDED => (observer.notify)(Presentation::Occluded),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Graphics::Dxgi::DXGI_ERROR_WAS_STILL_DRAWING;

    #[test]
    fn only_a_queued_frame_of_the_registered_window_counts() {
        thread_local! { static CALLS: Cell<(usize, usize)> = const { Cell::new((0, 0)) }; }
        observe_presentations(17, |result| {
            let (visible, covered) = CALLS.get();
            CALLS.set(match result {
                Presentation::Queued(71) => (visible + 1, covered),
                Presentation::Queued(_) => panic!("wrong scene"),
                Presentation::Occluded => (visible, covered + 1),
            });
        });
        submitted(17, DXGI_ERROR_WAS_STILL_DRAWING, 68);
        submitted(17, DXGI_STATUS_OCCLUDED, 69);
        submitted(18, S_OK, 70);
        submitted(17, S_OK, 71);
        observe_presentations(0, |_| unreachable!());
        submitted(17, S_OK, 72);
        assert_eq!(CALLS.get(), (1, 1));
    }

    #[test]
    fn synchronous_restore_cannot_complete_the_previous_interval() {
        use windows::Win32::UI::WindowsAndMessaging::{
            SIZE_MINIMIZED, SIZE_RESTORED, WM_ACTIVATE, WM_SHOWWINDOW, WM_SIZE,
        };
        thread_local! { static SEEN: Cell<Option<u64>> = const { Cell::new(None) }; }
        observe_presentations(71, |_| SEEN.set(presentation_interval()));
        let first = presentation_interval().unwrap();
        notice(72, WM_SHOWWINDOW, 0);
        notice(71, WM_SIZE, SIZE_RESTORED as usize);
        assert_eq!(presentation_interval(), Some(first));
        notice(71, WM_SIZE, SIZE_MINIMIZED as usize);
        assert_eq!(presentation_interval(), None);
        notice(71, WM_SIZE, SIZE_RESTORED as usize);
        // No visibility callback between WM_SIZE and this Present.
        submitted(71, S_OK, 13);
        let after = SEEN.get().unwrap();
        assert_ne!(after, first);
        notice(71, WM_SHOWWINDOW, 0);
        notice(71, WM_ACTIVATE, 1 << 16);
        notice(71, WM_SHOWWINDOW, 1);
        assert_eq!(presentation_interval(), None);
        notice(71, WM_ACTIVATE, 1);
        submitted(71, S_OK, 13);
        assert_ne!(SEEN.get().unwrap(), after);
        observe_presentations(0, |_| unreachable!());
    }
}
