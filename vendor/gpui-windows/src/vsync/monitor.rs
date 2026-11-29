//! The window monitor's vertical blank clock, including software raster.

use windows::{
    Win32::{
        Foundation::HWND,
        Graphics::{
            Dxgi::{IDXGIFactory6, IDXGIOutput},
            Gdi::{HMONITOR, MONITOR_DEFAULTTONEAREST, MonitorFromWindow},
        },
    },
    core::Interface,
};

#[derive(Default)]
pub(super) struct MonitorClock {
    monitor: HMONITOR,
    factory: usize,
    output: Option<IDXGIOutput>,
}

impl MonitorClock {
    pub(super) fn wait(&mut self, hwnd: HWND, factory: &IDXGIFactory6) -> bool {
        let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
        let generation = factory.as_raw() as usize;
        if self.monitor != monitor || self.factory != generation {
            self.monitor = monitor;
            self.factory = generation;
            self.output = find_output(factory, monitor);
        }
        let Some(output) = &self.output else {
            return false;
        };
        // A successful wait may be short when requested just before vblank.
        // Sleeping again in that case skips the refresh we just waited for.
        if unsafe { output.WaitForVBlank() }.is_ok() {
            true
        } else {
            self.output = None;
            self.factory = 0;
            false
        }
    }
}

fn find_output(factory: &IDXGIFactory6, monitor: HMONITOR) -> Option<IDXGIOutput> {
    if monitor.is_invalid() {
        return None;
    }
    // WARP has no outputs: enumerate physical adapters independently of the
    // raster device so software and hardware use the same display clock.
    for adapter_index in 0.. {
        let Ok(adapter) = (unsafe { factory.EnumAdapters1(adapter_index) }) else {
            break;
        };
        for output_index in 0.. {
            let Ok(output) = (unsafe { adapter.EnumOutputs(output_index) }) else {
                break;
            };
            if unsafe { output.GetDesc() }.is_ok_and(|desc| desc.Monitor == monitor) {
                return Some(output);
            }
        }
    }
    None
}
