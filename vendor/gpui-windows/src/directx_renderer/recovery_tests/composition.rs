//! KaminIDE patch: the composition of a real window, which is never shown.

use super::*;
use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_WARP;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::DirectComposition::IDCompositionDevice2;
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_ALPHA_MODE_PREMULTIPLIED, DXGI_FORMAT_B8G8R8A8_UNORM,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, WS_EX_NOREDIRECTIONBITMAP, WS_POPUP,
};
use windows::core::{Interface as _, w};

struct Window(HWND);

impl Window {
    fn new() -> Self {
        // SAFETY: a plain hidden window of a class of the system.
        Self(unsafe {
            CreateWindowExW(
                WS_EX_NOREDIRECTIONBITMAP,
                w!("STATIC"),
                None,
                WS_POPUP,
                0,
                0,
                64,
                48,
                None,
                None,
                None,
                None,
            )
            .unwrap()
        })
    }
}

impl Drop for Window {
    fn drop(&mut self) {
        // SAFETY: made by this thread.
        unsafe { DestroyWindow(self.0) }.unwrap();
    }
}

fn software() -> ID3D11Device {
    let mut device = None;
    // SAFETY: plain calls; the device is written to a local.
    unsafe {
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_WARP,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            None,
        )
        .unwrap();
    }
    device.unwrap()
}

/// The old composition has to let the window go before the next one takes it,
/// and each takes pictures of another graphics device.
#[test]
fn a_window_is_composed_again_after_its_device_is_lost() {
    let window = Window::new();
    let (a, b) = (
        DirectXDevices::new().unwrap(),
        DirectXDevices::new().unwrap(),
    );
    let other = software();
    let mut r = renderer(&a);
    for devices in [&a, &b, &a] {
        r.recover_with(|disabled| {
            assert!(!disabled);
            RecoveryResources::new(devices, 64, 48, window.0, disabled, false)
        })
        .unwrap();
        assert_eq!(r.dev().device, devices.device);
        let over = r.composition((64, 48), 1.0).unwrap();
        // SAFETY: plain calls on live objects of this thread.
        unsafe {
            let device: IDCompositionDevice2 = over.device.cast().unwrap();
            let surface = (device.CreateSurfaceFactory(&other).unwrap())
                .CreateSurface(
                    8,
                    8,
                    DXGI_FORMAT_B8G8R8A8_UNORM,
                    DXGI_ALPHA_MODE_PREMULTIPLIED,
                )
                .unwrap();
            let mut at = Default::default();
            let texture: ID3D11Texture2D = surface.BeginDraw(None, &mut at).unwrap();
            assert_eq!(texture.GetDevice().unwrap(), other);
            drop(texture);
            surface.EndDraw().unwrap();
            let visual = over.device.CreateVisual().unwrap();
            visual.SetContent(&surface).unwrap();
            over.root.AddVisual(&visual, true, &over.content).unwrap();
            over.device.Commit().unwrap();
            over.root.RemoveVisual(&visual).unwrap();
            over.device.Commit().unwrap();
        }
    }
}
