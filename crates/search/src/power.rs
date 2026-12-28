//! How Windows schedules this process.

/// Windows throttles a window-less process that runs in the background
/// (EcoQoS): measured, a search in this long-lived process became 2–4 times
/// slower than in a freshly started `rg.exe` within seconds of starting.
/// Searches answer a waiting user, so this process opts out, as a foreground
/// tool would be treated.
#[cfg(windows)]
pub fn opt_out_of_power_throttling() {
    use windows::Win32::System::Threading::{
        GetCurrentProcess, PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        PROCESS_POWER_THROTTLING_EXECUTION_SPEED, PROCESS_POWER_THROTTLING_STATE,
        ProcessPowerThrottling, SetProcessInformation,
    };
    let state = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        StateMask: 0,
    };
    // SAFETY: the pointer and size describe state, which outlives the call.
    let _ = unsafe {
        SetProcessInformation(
            GetCurrentProcess(),
            ProcessPowerThrottling,
            (&raw const state).cast(),
            u32::try_from(std::mem::size_of_val(&state)).unwrap_or(0),
        )
    };
}

#[cfg(not(windows))]
pub fn opt_out_of_power_throttling() {}
