//! The notice borrows the last position without seeding the layout cache.
//! The preceding process may still be finishing its last write.

use super::ring::art::Stand;
use gpui_windows::LaunchPlacement;
use serde_json::Value;
use std::sync::mpsc;
use std::time::Duration;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::WindowsAndMessaging::*;

/// Where the program stood, and whether it was dark.
pub(super) fn appearance() -> (Option<LaunchPlacement>, bool) {
    // A slow disk costs the notice its place, not the launch its time.
    let (send, read) = mpsc::channel();
    let _ = std::thread::Builder::new()
        .name("waiting-place".into())
        .spawn(move || {
            let layout = crate::layout_store::on_disk();
            let _ = send.send((layout["windowBounds"].clone(), dark(&layout)));
        });
    let (bounds, dark) = read
        .recv_timeout(Duration::from_millis(80))
        .unwrap_or((Value::Null, true));
    let place = LaunchPlacement::choose(
        crate::startup::instrumentation().scale_factor,
        |screens, work| crate::window_place::choose(&bounds, screens, work),
    );
    (place, dark)
}

fn dark(layout: &Value) -> bool {
    layout["contributedThemeDarkUi"]
        .as_bool()
        .filter(|_| layout["contributedThemeId"].is_string())
        .unwrap_or_else(|| layout["themeChoice"] != "light")
}

/// How the ring stands in this window. `None`: it has no size.
pub(super) fn of(hwnd: HWND, dark: bool) -> Option<Stand> {
    let mut area = RECT::default();
    // SAFETY: queries a window of this thread; the rectangle is a local.
    let scale = unsafe {
        GetClientRect(hwnd, &mut area).ok()?;
        GetDpiForWindow(hwnd).max(96) as f32 / 96.0
    };
    (area.right > 0 && area.bottom > 0).then_some(Stand {
        window: (area.right as u32, area.bottom as u32),
        scale,
        dark,
    })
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_start_is_as_dark_as_the_program_was() {
        assert!(dark(&Value::Null));
        assert!(!dark(&json!({"themeChoice": "light"})));
        let theme = |dark: bool| json!({"themeChoice": "light", "contributedThemeId": "a", "contributedThemeDarkUi": dark});
        assert!(super::dark(&theme(true)) && !super::dark(&theme(false)));
    }
}
