//! KaminIDE patch: observe successful submissions on one window's render thread.
//! No capture, readback, extra timer or request for a frame.

use std::cell::Cell;
use windows::Win32::Foundation::{DXGI_STATUS_OCCLUDED, S_OK};

/// A covered window interrupted measurement, even if the DXGI call succeeded.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Presentation {
    Queued,
    Occluded,
}

#[derive(Clone, Copy)]
struct Observer {
    window: isize,
    notify: fn(Presentation),
}

thread_local! {
    static OBSERVER: Cell<Option<Observer>> = const { Cell::new(None) };
}

/// Notify after DXGI accepts a frame for this HWND or reports it occluded.
/// This says nothing about scanout. Do not re-enter the renderer here.
pub fn observe_presentations(window: isize, notify: fn(Presentation)) {
    OBSERVER.set((window != 0).then_some(Observer { window, notify }));
}

pub(crate) fn submitted(window: isize, result: windows::core::HRESULT) {
    if let Some(observer) = OBSERVER.get()
        && observer.window == window
    {
        match result {
            S_OK => (observer.notify)(Presentation::Queued),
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
                Presentation::Queued => (visible + 1, covered),
                Presentation::Occluded => (visible, covered + 1),
            });
        });
        submitted(17, DXGI_ERROR_WAS_STILL_DRAWING);
        submitted(17, DXGI_STATUS_OCCLUDED);
        submitted(18, S_OK);
        submitted(17, S_OK);
        observe_presentations(0, |_| unreachable!());
        submitted(17, S_OK);
        assert_eq!(CALLS.get(), (1, 1));
    }
}
