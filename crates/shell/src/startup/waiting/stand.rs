//! The notice borrows the last position without seeding the layout cache.
//! The preceding process may still be finishing its last write.

use super::picture::Wear;
use gpui_windows::LaunchPlacement;
use serde_json::Value;
use std::sync::mpsc;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::*;

pub(super) fn appearance() -> (Option<LaunchPlacement>, Wear) {
    // A slow photo must not cost the notice its position. Give all disk
    // reads together the same budget as the layout alone.
    let until = Instant::now() + Duration::from_millis(80);
    let (position, bounds) = mpsc::channel();
    let (send, read) = mpsc::channel();
    let _ = std::thread::Builder::new()
        .name("waiting-place".into())
        .spawn(move || {
            let layout = crate::layout_store::on_disk();
            if position.send(layout["windowBounds"].clone()).is_err() {
                return;
            }
            let wear = if crate::shutdown::owner().is_some() {
                Wear::kept(&layout)
            } else {
                Wear::kept(&Value::Null)
            };
            let _ = send.send(wear);
        });
    let left = || until.saturating_duration_since(Instant::now());
    let bounds = bounds.recv_timeout(left()).unwrap_or_default();
    let place = LaunchPlacement::choose(
        crate::startup::instrumentation().scale_factor,
        |screens, work| crate::window_place::choose(&bounds, screens, work),
    );
    let wear = read
        .recv_timeout(left())
        .unwrap_or_else(|_| Wear::kept(&Value::Null));
    (place, wear)
}

pub(super) fn show(hwnd: HWND, place: Option<LaunchPlacement>) {
    // SAFETY: the calling thread owns this newly created window.
    unsafe {
        if let Some(place) = place.and_then(|p| p.placement(hwnd).ok())
            && SetWindowPlacement(hwnd, &place).is_ok()
        {
            return;
        }
        let _ = ShowWindow(hwnd, SW_SHOWNA);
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
