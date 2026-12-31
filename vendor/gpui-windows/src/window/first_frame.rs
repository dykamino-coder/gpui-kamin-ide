//! KaminIDE patch: hand over from a launch window of a different size.
//! Give the real window its final placement and let it draw, but keep its
//! empty surface out of the compositor until the first picture is ready.

use super::*;
use std::cell::OnceCell;

type Target = OnceCell<Weak<WindowsWindowInner>>;

thread_local! {
    static NEXT: Cell<Weak<Target>> = Cell::default();
}

/// Handoff from a startup notice to a window on this UI thread.
pub struct FirstFrame(Rc<Target>);

impl FirstFrame {
    /// Defer the next visible window on this UI thread only.
    pub fn defer() -> Self {
        let target = Rc::new(Target::new());
        NEXT.set(Rc::downgrade(&target));
        Self(target)
    }

    pub(super) fn attach(&self, window: &Rc<WindowsWindowInner>) {
        let _ = self.0.set(Rc::downgrade(window));
        cloak(window.hwnd, true).log_err();
    }

    /// True only when a frame has retired and Windows shows the surface.
    /// The caller keeps its notice and retries on a failed handoff.
    pub fn reveal(&self, focus: bool) -> bool {
        let Some(window) = self.0.get().and_then(Weak::upgrade) else {
            return false;
        };
        let ready = window
            .state
            .renderer
            .try_borrow()
            .is_ok_and(|renderer| renderer.frame_retired());
        let hwnd = window.hwnd;
        if !ready || cloak(hwnd, false).is_err() || !visible(hwnd) {
            return false;
        }
        // SAFETY: this thread owns the window. No renderer borrow crosses
        // these calls, which may deliver messages synchronously.
        unsafe {
            let _ = EnableWindow(hwnd, true);
            if focus {
                let _ = SetForegroundWindow(hwnd);
            }
        }
        true
    }
}

pub(super) fn take() -> Option<FirstFrame> {
    NEXT.take().upgrade().map(FirstFrame)
}

fn visible(hwnd: HWND) -> bool {
    let mut hidden = 0u32;
    // SAFETY: DWM writes one DWORD to the supplied buffer.
    unsafe {
        IsWindowVisible(hwnd).as_bool()
            && !IsIconic(hwnd).as_bool()
            && DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                std::ptr::from_mut(&mut hidden).cast(),
                size_of_val(&hidden) as u32,
            )
            .is_ok()
            && hidden == 0
    }
}

fn cloak(hwnd: HWND, hidden: bool) -> windows::core::Result<()> {
    let value = BOOL::from(hidden);
    // SAFETY: the UI thread owns this window and DWM copies the BOOL.
    unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_CLOAK,
            std::ptr::from_ref(&value).cast(),
            size_of_val(&value) as u32,
        )
    }
}
