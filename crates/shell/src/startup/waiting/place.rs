//! Where the window of the program stood, in the pixels of the screen.
//!
//! The place the program itself restores is written in its own units and needs
//! its list of monitors. The waiting window comes before that.

use serde_json::Value;

/// x, y, width and height.
pub(super) type Place = [i32; 4];

const LEAST: i32 = 200;

/// `windowBounds` of the layout: the place, and whether the window was maximized.
pub(super) fn saved(bounds: &Value) -> Option<(Place, bool)> {
    let device = bounds.get("device")?.as_array()?;
    let mut place = [0; 4];
    for (to, from) in place.iter_mut().zip(device) {
        *to = i32::try_from(from.as_i64()?).ok()?;
    }
    let whole = device.len() == 4 && place[2] >= LEAST && place[3] >= LEAST;
    let maximized = bounds.get("maximized").and_then(Value::as_bool);
    whole.then_some((place, maximized == Some(true)))
}

/// The visible frame of a window.
#[cfg(windows)]
pub(crate) fn device(window: &gpui::Window) -> Option<Place> {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute};
    let hwnd = HWND(crate::toast::raw_hwnd(window) as *mut _);
    let mut rect = RECT::default();
    // SAFETY: the structure outlives the call and its size is given.
    unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            std::ptr::from_mut(&mut rect).cast(),
            size_of::<RECT>() as u32,
        )
    }
    .ok()?;
    Some([
        rect.left,
        rect.top,
        rect.right - rect.left,
        rect.bottom - rect.top,
    ])
}

#[cfg(not(windows))]
pub(crate) fn device(_window: &gpui::Window) -> Option<Place> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_record_without_a_whole_place_gives_none() {
        let good = json!({"device": [-1920, 40, 1600, 900], "maximized": true});
        assert_eq!(saved(&good), Some(([-1920, 40, 1600, 900], true)));
        for bad in [
            json!({"x": 1, "y": 1, "w": 1600, "h": 900}),
            json!({"device": null}),
            json!({"device": [0, 0, 1600]}),
            json!({"device": [0, 0, 1600, 10]}),
            json!({"device": [0, 0, "wide", 900]}),
        ] {
            assert_eq!(saved(&bad), None, "{bad}");
        }
    }
}
