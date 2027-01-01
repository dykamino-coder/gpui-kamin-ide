//! KaminIDE patch: change the size of the client UI independently of monitor DPI.
//! The monitor still owns screen coordinates, the restore rectangle and the
//! minimum native window size. The combined factor owns all client coordinates.

use super::*;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use windows::UI::ViewManagement::UISettings;

pub(super) const MSG: u32 = WM_USER + 11;

thread_local! {
    static INITIAL: Cell<u16> = const { Cell::new(100) };
}

/// Read the Windows Accessibility text setting without changing system DPI.
pub fn system_text_scale() -> u16 {
    UISettings::new()
        .and_then(|settings| settings.TextScaleFactor())
        .map_or(100, |scale| (scale * 100.0).round().clamp(100.0, 225.0) as u16)
}

/// Percentage used to convert client sizes to desktop placement units.
pub fn initial_ui_scale() -> u16 {
    INITIAL.get()
}

/// Set the initial scale for subsequent windows on this UI thread.
pub fn set_initial_ui_scale(percent: u16) {
    INITIAL.set(percent.clamp(50, 300));
}

/// Queue a client resize outside the current GPUI borrow. The message owns
/// its argument, so closing the window before dispatch needs no clean-up.
pub fn request_ui_scale(window: &Window, percent: u16) -> bool {
    let Ok(handle) = HasWindowHandle::window_handle(window) else {
        return false;
    };
    let RawWindowHandle::Win32(win) = handle.as_raw() else {
        return false;
    };
    let hwnd = HWND(win.hwnd.get() as *mut _);
    // SAFETY: GPUI owns the handle for this call. No borrowed pointers escape.
    unsafe { PostMessageW(Some(hwnd), MSG, WPARAM(percent as usize), LPARAM(0)) }.is_ok()
}

pub(crate) struct Scale {
    monitor: Cell<f32>,
    percent: Cell<u16>,
}

impl Scale {
    pub(crate) fn new(dpi: f32) -> Self {
        Self {
            monitor: Cell::new(dpi),
            percent: Cell::new(INITIAL.get()),
        }
    }

    pub(crate) fn monitor(&self) -> f32 {
        self.monitor.get()
    }

    pub(crate) fn set_monitor(&self, factor: f32) -> f32 {
        self.monitor.set(factor);
        self.get()
    }

    pub(crate) fn zoom(&self) -> f32 {
        f32::from(self.percent.get()) / 100.0
    }

    pub(crate) fn get(&self) -> f32 {
        self.monitor() * self.zoom()
    }
}

impl WindowsWindowInner {
    pub(super) fn handle_ui_scale(self: &std::rc::Rc<Self>, handle: HWND, value: WPARAM) -> Option<isize> {
        let scale = &self.state.scale_factor;
        if !(50..=300).contains(&value.0) || scale.percent.get() == value.0 as u16 {
            return Some(0);
        }
        let mut rect = RECT::default();
        // SAFETY: live client handle from this message, local output rectangle.
        unsafe { GetClientRect(handle, &mut rect) }.log_err()?;
        scale.percent.set(value.0 as u16);
        let factor = scale.get();
        self.state.direct_manipulation.set_scale_factor(factor);
        let width = DevicePixels((rect.right - rect.left).max(1));
        let height = DevicePixels((rect.bottom - rect.top).max(1));
        self.handle_size_change(size(width, height), factor, false);
        self.state.frame_demand.request();
        Some(0)
    }
}
