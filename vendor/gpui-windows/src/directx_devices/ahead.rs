//! KaminIDE patch: the device of the window, made before the platform needs it.
//!
//! The first Direct3D device of a process loads the driver of the adapter, which
//! takes hundreds of milliseconds. An application that has other work before its
//! window can have the device made in a thread of its own meanwhile.

use super::*;
use std::thread::JoinHandle;

/// A device with what it was made from. Every part is free-threaded.
pub(crate) struct NewDevice {
    pub(super) debug_layer_available: bool,
    pub(super) dxgi_factory: IDXGIFactory6,
    pub(super) adapter: IDXGIAdapter1,
    pub(super) device: ID3D11Device,
    pub(super) device_context: ID3D11DeviceContext,
}

impl NewDevice {
    pub(super) fn create(
        preference: &crate::GpuAdapterPreference,
        debug_device: gpui::DebugDevice,
    ) -> Result<Self> {
        let debug_layer_available = check_debug_layer_available();
        crate::gpu_context::validate_mode(preference, debug_device)?;
        let dxgi_factory =
            get_dxgi_factory(debug_layer_available).context("Creating DXGI factory")?;
        let (adapter, device, device_context, feature_level) =
            get_adapter(&dxgi_factory, debug_layer_available, preference, debug_device)
                .context("Getting DXGI adapter")?;
        let level = match feature_level {
            D3D_FEATURE_LEVEL_11_1 => "11.1",
            D3D_FEATURE_LEVEL_11_0 => "11.0",
            D3D_FEATURE_LEVEL_10_1 => "10.1",
            _ => unreachable!(),
        };
        log::info!("Created device with Direct3D {level} feature level.");
        Ok(Self {
            debug_layer_available,
            dxgi_factory,
            adapter,
            device,
            device_context,
        })
    }
}

/// The device a thread is making for [`crate::WindowsPlatform::use_device`].
pub struct DeviceAhead {
    preference: crate::GpuAdapterPreference,
    work: JoinHandle<Result<NewDevice>>,
}

impl DeviceAhead {
    /// `None` when the thread did not start: the platform makes the device itself.
    pub fn begin(preference: crate::GpuAdapterPreference) -> Option<Self> {
        let wanted = preference.clone();
        let work = std::thread::Builder::new()
            .name("start-gpu".into())
            .spawn(move || NewDevice::create(&wanted, gpui::DebugDevice::Default))
            .ok()?;
        Some(Self { preference, work })
    }

    /// Waits for the device. `None` leaves the platform to make its own, which
    /// also reports a failure where it always did: the device is for another
    /// adapter or backend, it was not made, or it is lost already.
    pub(crate) fn finish(
        self,
        preference: &crate::GpuAdapterPreference,
        debug_device: gpui::DebugDevice,
    ) -> Option<NewDevice> {
        if self.preference != *preference || debug_device != gpui::DebugDevice::Default {
            return None;
        }
        let made = self.work.join().ok()?.log_err()?;
        unsafe { made.device.GetDeviceRemovedReason() }.log_err()?;
        Some(made)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GpuAdapterPreference as Gpu;

    #[test]
    fn hands_over_the_device_of_the_wanted_adapter_only() {
        let made = |wanted: &Gpu, mode| {
            DeviceAhead::begin(Gpu::Software)
                .expect("a thread starts")
                .finish(wanted, mode)
        };
        let device = made(&Gpu::Software, gpui::DebugDevice::Default).expect("WARP is there");
        let desc = unsafe { device.adapter.GetDesc1() }.expect("the adapter describes itself");
        assert_ne!(desc.Flags & 2, 0);
        assert!(made(&Gpu::Default, gpui::DebugDevice::Default).is_none());
        assert!(made(&Gpu::Software, gpui::DebugDevice::Warp).is_none());
    }

    #[test]
    fn a_missing_adapter_leaves_the_platform_to_say_so() {
        let missing = Gpu::ByName("no such adapter".into());
        let ahead = DeviceAhead::begin(missing.clone()).expect("a thread starts");
        assert!(ahead.finish(&missing, gpui::DebugDevice::Default).is_none());
    }
}
