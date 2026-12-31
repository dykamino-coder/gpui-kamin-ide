//! KaminIDE patch: hand over from a launch window of a different size.
//! Give the real window its final placement and let it draw, but keep its
//! empty surface out of the compositor until the first picture is ready.

use super::*;
use std::cell::OnceCell;

type Target = OnceCell<Weak<WindowsWindowInner>>;

thread_local! {
    static NEXT: Cell<Weak<Target>> = Cell::default();
}

/// Dropping this guard reveals the window, including on an early return.
pub struct FirstFrame(Rc<Target>);

impl FirstFrame {
    /// Defer the next visible window on this UI thread only.
    pub fn defer() -> Self {
        let target = Rc::new(Target::new());
        NEXT.set(Rc::downgrade(&target));
        Self(target)
    }

    /// The compositor has taken the first frame from the queue.
    pub fn ready(&self) -> bool {
        let Some(window) = self.0.get().and_then(Weak::upgrade) else {
            return true;
        };
        window
            .state
            .renderer
            .try_borrow()
            .is_ok_and(|renderer| renderer.frame_retired())
    }
}

pub(super) fn attach(window: &Rc<WindowsWindowInner>) {
    if let Some(target) = NEXT.take().upgrade() {
        let _ = target.set(Rc::downgrade(window));
        cloak(window.hwnd, true);
    }
}

impl Drop for FirstFrame {
    fn drop(&mut self) {
        if let Some(window) = self.0.get().and_then(Weak::upgrade) {
            cloak(window.hwnd, false);
        }
    }
}

fn cloak(hwnd: HWND, hidden: bool) {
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
    .log_err();
}
