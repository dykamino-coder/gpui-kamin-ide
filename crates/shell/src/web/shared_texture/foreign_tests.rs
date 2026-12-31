//! Frames that do not open on the adapter of the window, on real WARP devices.

use super::super::super::gpu_texture::GpuTexture;
use super::super::super::open_shared::{Refusal, open_by_handle};
use super::{FOREIGN_LIMIT, forget, gives_up, store};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HMODULE};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_WARP;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::{Common::*, DXGI_SHARED_RESOURCE_READ, IDXGIResource1};
use windows::Win32::System::Threading::CreateEventW;
use windows::core::Interface;

fn device() -> ID3D11Device {
    let mut device = None;
    unsafe {
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_WARP,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_FLAG(0),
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

/// A texture shared the way CEF shares its frames, with its handle.
fn frame(device: &ID3D11Device) -> (GpuTexture, HANDLE) {
    let desc = D3D11_TEXTURE2D_DESC {
        Width: 2,
        Height: 2,
        MipLevels: 1,
        ArraySize: 1,
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        Usage: D3D11_USAGE_DEFAULT,
        BindFlags: (D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_RENDER_TARGET.0) as u32,
        CPUAccessFlags: 0,
        MiscFlags: (D3D11_RESOURCE_MISC_SHARED_NTHANDLE.0 | D3D11_RESOURCE_MISC_SHARED.0) as u32,
    };
    let mut texture = None;
    unsafe {
        device
            .CreateTexture2D(&desc, None, Some(&mut texture))
            .unwrap();
        let texture = texture.unwrap();
        let handle = texture
            .cast::<IDXGIResource1>()
            .unwrap()
            .CreateSharedHandle(None, DXGI_SHARED_RESOURCE_READ.0, None)
            .unwrap();
        (GpuTexture::from_owned(texture.into_raw()).unwrap(), handle)
    }
}

#[test]
fn a_frame_opens_on_its_adapter_and_anything_else_is_foreign() {
    let (chromium, window) = (device(), device());
    let (_texture, handle) = frame(&chromium);
    assert!(open_by_handle(window.as_raw() as isize, handle.0 as isize).is_ok());
    let other = unsafe { CreateEventW(None, false, false, None) }.unwrap();
    assert_eq!(
        open_by_handle(window.as_raw() as isize, other.0 as isize).err(),
        Some(Refusal::Foreign)
    );
    unsafe {
        CloseHandle(handle).unwrap();
        CloseHandle(other).unwrap();
    }
}

#[test]
fn replacing_a_frame_returns_the_old_texture_and_keeps_both_dirty_regions() {
    let id = "retire-after-publication";
    let device = device();
    let (texture, handle) = frame(&device);
    let full = (0, 0, 2, 2);
    assert!(store(id, texture.clone(), full, (0, 0, 1, 1)).is_none());
    let old = store(id, texture, full, (1, 1, 1, 1)).unwrap();
    assert_eq!(old.frame, 1);
    assert_eq!(super::take_damage(id, old.frame), Some(full));
    assert_eq!(super::take_damage(id, 2), Some(full));
    assert_eq!(super::pending_damage(id), None);
    forget(Some(id));
    unsafe { CloseHandle(handle) }.unwrap();
}

#[test]
fn a_view_without_a_frame_is_given_up_at_the_first_foreign_one() {
    let id = "foreign-first";
    assert!(gives_up(id));
    forget(Some(id));
}

#[test]
fn a_view_that_has_shown_frames_waits_for_more_foreign_ones() {
    let id = "foreign-later";
    let device = device();
    let (texture, handle) = frame(&device);
    store(id, texture.clone(), (0, 0, 2, 2), (0, 0, 2, 2));
    for _ in 1..FOREIGN_LIMIT {
        assert!(!gives_up(id));
    }
    store(id, texture, (0, 0, 2, 2), (0, 0, 2, 2));
    for _ in 1..FOREIGN_LIMIT {
        assert!(!gives_up(id), "a frame of our own starts the count again");
    }
    assert!(gives_up(id));
    forget(Some(id));
    unsafe { CloseHandle(handle) }.unwrap();
}
