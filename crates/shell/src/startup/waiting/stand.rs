//! The place of the waiting window among the monitors there are now.

use super::place;
use windows::Win32::Foundation::{POINT, RECT};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::HiDpi::GetDpiForSystem;

/// Where the program was left; its monitor may be gone.
pub(super) unsafe fn stand(saved: Option<&serde_json::Value>) -> (i32, i32, i32, i32, bool) {
    let saved = saved.and_then(place::saved);
    unsafe {
        if let Some(([x, y, w, h], maximized)) = saved {
            let middle = POINT {
                x: x + w / 2,
                y: y + h / 2,
            };
            let screen = MonitorFromPoint(middle, MONITOR_DEFAULTTONULL);
            if !screen.is_invalid() {
                if maximized && let Some(work) = work_of(screen) {
                    let (w, h) = (work.right - work.left, work.bottom - work.top);
                    return (work.left, work.top, w, h, true);
                }
                return (x, y, w, h, maximized);
            }
        }
        let main = MonitorFromPoint(POINT::default(), MONITOR_DEFAULTTOPRIMARY);
        let work = work_of(main).unwrap_or(RECT {
            right: 1280,
            bottom: 800,
            ..Default::default()
        });
        let scale = GetDpiForSystem() as f32 / 96.0;
        let size = |units: f32, most: i32| ((units * scale) as i32).min(most);
        let w = size(kamin_metrics::WINDOW_DEFAULT_WIDTH, work.right - work.left);
        let h = size(kamin_metrics::WINDOW_DEFAULT_HEIGHT, work.bottom - work.top);
        let x = work.left + (work.right - work.left - w) / 2;
        (x, work.top + (work.bottom - work.top - h) / 2, w, h, false)
    }
}

unsafe fn work_of(screen: HMONITOR) -> Option<RECT> {
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    unsafe { GetMonitorInfoW(screen, &mut info) }
        .as_bool()
        .then_some(info.rcWork)
}
