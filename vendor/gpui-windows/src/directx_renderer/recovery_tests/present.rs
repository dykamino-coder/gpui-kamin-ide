//! KaminIDE patch (BR-31A): a frame the renderer did not hand to the
//! compositor is presented by the next paint. Headless: no HWND is created.

use super::super::present_gate::FrameLatencyGate;
use super::*;
use gpui::{DamageRegion, RectSet};
use windows::Win32::Foundation::S_OK;
use windows::Win32::Graphics::Dxgi::DXGI_ERROR_WAS_STILL_DRAWING;
use windows::Win32::System::Threading::CreateSemaphoreW;

fn gate(count: i32) -> FrameLatencyGate {
    FrameLatencyGate::new(unsafe { CreateSemaphoreW(None, count, 1, None) }.unwrap())
}

#[test]
fn a_frame_dropped_at_the_gate_is_presented_by_the_next_paint() {
    let device = DirectXDevices::new().unwrap();
    let mut r = renderer(&device);
    let scene = Scene::default();
    // The compositor still holds the previous frame.
    r.resources.as_mut().unwrap().frame_gate = Some(gate(0));
    r.draw(&scene, WindowBackgroundAppearance::Opaque).unwrap();
    assert!(
        r.needs_presentation(),
        "dropped frame must be presented by the next paint"
    );
    // The queue has room again: the next paint presents and clears the flag.
    r.resources.as_mut().unwrap().frame_gate = Some(gate(1));
    r.draw(&scene, WindowBackgroundAppearance::Opaque).unwrap();
    assert!(!r.needs_presentation());
}

#[test]
fn a_refused_present_leaves_its_rectangles_owed() {
    let device = DirectXDevices::new().unwrap();
    let mut r = renderer(&device);
    let devices = r.devices.clone().unwrap();
    r.resources =
        Some(DirectXResources::new(&devices, 512, 128, HWND::default(), false).unwrap());
    (r.width, r.height) = (512, 128);
    assert!(r.res().back_buffer.is_some());
    r.retained.pending = std::array::from_fn(|_| DamageRegion::unchanged());
    let slot = r.buffer_slot().unwrap();
    let edit = |rects: &[[u32; 4]]| DamageRegion::Known(RectSet::of_pixels(rects.iter().copied()));
    let covers = |copied: &[[u32; 4]], [x, y, w, h]: [u32; 4]| {
        copied
            .iter()
            .any(|c| c[0] <= x && c[1] <= y && x + w <= c[0] + c[2] && y + h <= c[1] + c[3])
    };
    let (a, b, c) = ([224, 0, 64, 64], [0, 0, 64, 64], [448, 0, 64, 64]);
    r.retained.pending[slot].merge(&edit(&[a]));
    assert!(covers(&r.copy_to_back_buffer().unwrap(), a));
    r.presented(DXGI_ERROR_WAS_STILL_DRAWING).unwrap();
    assert!(r.needs_presentation());
    assert_eq!(r.buffer_slot(), Some(slot), "the buffer was not taken");

    r.retained.pending[slot].merge(&edit(&[b, c]));
    let copied = r.copy_to_back_buffer().unwrap();
    for rect in [a, b, c] {
        assert!(covers(&copied, rect), "{rect:?} is missing in {copied:?}");
    }
    r.presented(S_OK).unwrap();
    assert!(r.retained.pending[slot].is_unchanged());
    assert_ne!(r.buffer_slot(), Some(slot));
}
