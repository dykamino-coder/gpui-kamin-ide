//! The header of a recorded session: page, window and scale, display and its
//! refresh rate, build, and the machine (CPU, memory, GPU).

use gpui::{App, Window};
use serde_json::{Value, json};
use std::path::Path;

/// The facts a session is read against.
pub fn header(page: Option<&Path>, viewport: (f32, f32), window: &Window, cx: &App) -> Value {
    let size = window.viewport_size();
    let display = window.display(cx).map(|d| {
        let b = d.bounds();
        json!({"bounds": [f32::from(b.origin.x), f32::from(b.origin.y),
            f32::from(b.size.width), f32::from(b.size.height)]})
    });
    let gpu = window.gpu_specs().map(|s| {
        json!({"device": s.device_name, "driver": s.driver_name, "driver_info": s.driver_info,
            "software": s.is_software_emulated})
    });
    json!({
        "page": page.map(|p| p.display().to_string()),
        "window": {"css": [f32::from(size.width), f32::from(size.height)],
            "page_viewport": [viewport.0, viewport.1], "scale": window.scale_factor()},
        "display": display,
        "refresh_hz": refresh_hz(),
        "build": {"version": env!("CARGO_PKG_VERSION"),
            "profile": if cfg!(debug_assertions) { "debug" } else { "release" }},
        "hardware": {
            "cpu": cpu_name(),
            "logical_cores": std::thread::available_parallelism().map_or(0, |n| n.get()),
            "memory_bytes": memory_bytes(),
            "gpu": gpu,
        },
    })
}

/// The refresh rate of the primary display's current mode.
#[cfg(windows)]
fn refresh_hz() -> Option<u32> {
    use windows::Win32::Graphics::Gdi::{DEVMODEW, ENUM_CURRENT_SETTINGS, EnumDisplaySettingsW};
    let mut mode = DEVMODEW {
        dmSize: std::mem::size_of::<DEVMODEW>() as u16,
        ..Default::default()
    };
    // The mode struct is this call's; no device name means the primary display.
    let ok = unsafe { EnumDisplaySettingsW(None, ENUM_CURRENT_SETTINGS, &mut mode) };
    ok.as_bool().then_some(mode.dmDisplayFrequency)
}

#[cfg(not(windows))]
fn refresh_hz() -> Option<u32> {
    None
}

/// Physical memory of the machine.
#[cfg(windows)]
fn memory_bytes() -> Option<u64> {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // The status struct is this call's.
    unsafe { GlobalMemoryStatusEx(&mut status) }.ok()?;
    Some(status.ullTotalPhys)
}

#[cfg(not(windows))]
fn memory_bytes() -> Option<u64> {
    None
}

/// The processor's brand string (CPUID leaves 0x80000002..=0x80000004).
#[cfg(target_arch = "x86_64")]
fn cpu_name() -> Option<String> {
    use std::arch::x86_64::__cpuid;
    // CPUID only reads processor identification registers.
    #[allow(unused_unsafe)]
    let leaf = |n: u32| unsafe { __cpuid(n) };
    if leaf(0x8000_0000).eax < 0x8000_0004 {
        return None;
    }
    let bytes: Vec<u8> = (0x8000_0002..=0x8000_0004u32)
        .map(leaf)
        .flat_map(|r| [r.eax, r.ebx, r.ecx, r.edx])
        .flat_map(u32::to_le_bytes)
        .collect();
    let name = String::from_utf8_lossy(&bytes);
    Some(
        name.trim_matches(|c: char| c == '\0' || c.is_whitespace())
            .to_owned(),
    )
}

#[cfg(not(target_arch = "x86_64"))]
fn cpu_name() -> Option<String> {
    None
}
