//! The notice borrows the last position without seeding the layout cache.
//! The preceding process may still be finishing its last write.

use serde_json::Value;
use std::sync::mpsc;
use std::time::Duration;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::*;

pub(super) fn layout() -> Value {
    if crate::shutdown::owner().is_some() {
        return crate::layout_store::on_disk();
    }
    // A blocked disk must not keep the notice from appearing.
    let (send, read) = mpsc::channel();
    let _ = std::thread::Builder::new()
        .name("waiting-place".into())
        .spawn(move || {
            let _ = send.send(crate::layout_store::on_disk());
        });
    read.recv_timeout(Duration::from_millis(80))
        .unwrap_or_default()
}

pub(super) fn show(hwnd: HWND, layout: &Value) {
    let place = gpui_windows::FirstFrame::placement(
        hwnd,
        crate::startup::instrumentation().scale_factor,
        |screens, work| crate::window_place::choose(&layout["windowBounds"], screens, work),
    );
    // SAFETY: the calling thread owns this newly created window.
    unsafe {
        if let Ok(place) = place
            && SetWindowPlacement(hwnd, &place).is_ok()
        {
            return;
        }
        let _ = ShowWindow(hwnd, SW_SHOW);
    }
}

/// Like the main window, draw through the caption but keep Windows' resize
/// margins. When maximized, all four margins lie beyond the work area.
pub(super) unsafe fn client(hwnd: HWND, w: WPARAM, l: LPARAM) -> LRESULT {
    // SAFETY: WM_NCCALCSIZE with nonzero wParam supplies NCCALCSIZE_PARAMS.
    unsafe {
        let params = l.0 as *mut NCCALCSIZE_PARAMS;
        let before = (*params).rgrc[0];
        let result = DefWindowProcW(hwnd, WM_NCCALCSIZE, w, l);
        let rect = &mut (*params).rgrc[0];
        rect.top = before.top;
        if IsZoomed(hwnd).as_bool() {
            rect.top += rect.left - before.left;
        }
        result
    }
}
