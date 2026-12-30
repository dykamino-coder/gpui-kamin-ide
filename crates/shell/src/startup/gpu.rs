//! Политика GPU шелла: конфигурация процесса и журнал фактического устройства.

#[cfg(windows)]
#[allow(
    clippy::disallowed_methods,
    reason = "shell launch reads GPU configuration"
)]
fn preference() -> anyhow::Result<gpui_windows::GpuAdapterPreference> {
    policy(std::env::var("KAMIN_GPU_ADAPTER").ok().as_deref())
}

/// The adapter of the window unless `KAMIN_GPU_ADAPTER` names another one: the
/// first in the order of DXGI, which starts with the adapter of the primary
/// display. Frames reach the screen without a copy between adapters, a laptop
/// does not wake its discrete adapter for text, and a machine without a hardware
/// adapter still gets the software one (the power policies list hardware only).
#[cfg(windows)]
fn policy(value: Option<&str>) -> anyhow::Result<gpui_windows::GpuAdapterPreference> {
    gpui_windows::GpuAdapterPreference::parse(value.unwrap_or("default"))
}

/// The adapter the window is created on, as Chromium's `use-adapter-luid` wants
/// it: `<high part>,<low part>`. `None` leaves the choice to Chromium: there is
/// no hardware adapter, or the policy names none (then the window does not open).
#[cfg(windows)]
pub fn window_adapter_luid() -> Option<String> {
    let adapters = gpui_windows::gpu_adapters(&preference().ok()?).ok()?;
    let first = adapters.first()?;
    Some(format!("{},{}", first.luid_high_part, first.luid_low_part))
}

pub fn run(on_launch: impl FnOnce(&mut gpui::App) + 'static) {
    #[cfg(windows)]
    let (app, platform, requested) = {
        let requested = preference().unwrap_or_else(|error| fail(error));
        let platform = std::rc::Rc::new(
            gpui_windows::WindowsPlatform::with_gpu_adapter(false, requested.clone())
                .unwrap_or_else(|error| fail(error)),
        );
        (
            gpui::Application::with_platform(platform.clone()),
            platform,
            requested,
        )
    };
    #[cfg(not(windows))]
    let app = gpui_platform::application();
    app.with_instrumentation(super::instrumentation())
        .with_assets(super::assets::Assets)
        .run(move |cx| {
            // Простой без кадров отдаёт свободную память кучи системе
            // (ленивая очистка mimalloc без новых освобождений не срабатывает).
            cx.on_idle(kamin_alloc::IDLE_RELEASE_DELAY, kamin_alloc::release_idle_memory);
            #[cfg(windows)]
            match platform.gpu_device_context() {
                Ok(actual) => {
                    // DXGI_ADAPTER_FLAG_SOFTWARE. The startup probe can see other adapters.
                    crate::web::gpu_mode::HARDWARE_WINDOW.store(
                        actual.queried_from_device && actual.adapter_flags & 2 == 0,
                        std::sync::atomic::Ordering::Relaxed,
                    );
                    crate::web::startup_log(format!(
                        "[boot] adapter selected policy={requested:?} name={:?} luid={:08X}:{:08X} vendor={:04X} device={:04X} umd={} feature_level={:X} flags={:X} generation={}",
                        actual.device_name, actual.luid_high_part as u32, actual.luid_low_part,
                        actual.vendor_id, actual.device_id, actual.driver_version,
                        actual.feature_level, actual.creation_flags, actual.generation,
                    ));
                }
                Err(error) => fail(error),
            }
            on_launch(cx);
        });
}

#[cfg(windows)]
#[allow(
    clippy::disallowed_methods,
    reason = "shell launch reads its configuration"
)]
fn fail(error: anyhow::Error) -> ! {
    crate::web::startup_log(format!("[boot] adapter error: {error:#}"));
    crate::web::flush_startup_log(std::time::Duration::from_secs(2));
    // A driven copy has nobody to press OK; its driver reads the exit code.
    if std::env::var_os("KAMIN_PROBE_PORT").is_none() {
        say(&error);
    }
    std::process::exit(2)
}

/// There is no window of our own to say it in: this is the part that draws them.
#[cfg(windows)]
#[allow(unsafe_code, reason = "native message box before the first window")]
fn say(error: &anyhow::Error) {
    use windows::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};
    let text = windows::core::HSTRING::from(format!(
        "KaminADE cannot start because the graphics device refused to open.\n\n{error:#}\n\n\
         Update or reinstall the graphics driver. To start on another adapter, set the \
         environment variable KAMIN_GPU_ADAPTER to minimum-power or high-performance."
    ));
    let title = windows::core::HSTRING::from("KaminADE");
    // SAFETY: both strings outlive the call, which returns when the box is closed.
    unsafe { MessageBoxW(None, &text, &title, MB_OK | MB_ICONERROR) };
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use gpui_windows::GpuAdapterPreference as Gpu;
    #[test]
    fn product_defaults_to_the_adapter_of_the_display_and_accepts_explicit_configuration() {
        assert_eq!(policy(None).unwrap(), Gpu::Default);
        assert_eq!(
            policy(Some("high-performance")).unwrap(),
            Gpu::HighPerformance
        );
        assert_eq!(policy(Some("minimum-power")).unwrap(), Gpu::MinimumPower);
        assert_eq!(policy(Some("default")).unwrap(), Gpu::Default);
        assert_eq!(
            policy(Some("Discrete GPU")).unwrap(),
            Gpu::ByName("discrete gpu".into())
        );
        assert_eq!(
            policy(Some("luid:00000000:000150BD")).unwrap(),
            Gpu::ByLuid {
                high_part: 0,
                low_part: 86205
            }
        );
        assert!(policy(Some("")).is_err());
    }
}
