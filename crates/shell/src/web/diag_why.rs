//! Frame-source attribution sampled at most once per second in the native log.

use super::diag_activity::Counts;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

#[derive(Default)]
struct Pending {
    frames: Counts,
    events: Counts,
}

// Only the report consumer touches previous samples.
#[derive(Default)]
pub(super) struct Reporter {
    sampled: Option<Instant>,
    cpu_ms: Option<u64>,
    machine: Option<super::diag_machine::Machine>,
    policy: Option<String>,
}
static STATS: LazyLock<Mutex<Pending>> = LazyLock::new(|| Mutex::new(Pending::default()));

pub(crate) fn tick(name: &'static str) {
    if let Ok(mut stats) = STATS.lock() {
        stats.events.add(name);
    }
}
pub(super) fn frame(id: &str, source: &str) {
    if let Ok(mut stats) = STATS.lock() {
        stats.frames.add(&format!("{id}/{source}"));
    }
    super::diag_views::frame(id);
}
pub(super) fn post(id: &str) {
    tick("wake/host-post");
    super::diag_views::post(id);
}

fn drain(counts: &Mutex<Pending>) -> Option<Pending> {
    counts
        .lock()
        .ok()
        .map(|mut counts| std::mem::take(&mut *counts))
}

pub(super) fn report(stats: &mut Reporter, instrumentation: &gpui::Instrumentation) {
    let now = Instant::now();
    if !sample_due(stats.sampled, now) {
        return;
    }
    // Release the lock used by input and frame callbacks before sorting,
    // formatting or asking Windows about process memory and policy.
    let Some(mut pending) = drain(&STATS) else {
        return;
    };
    let interval = stats
        .sampled
        .map(|last| now.duration_since(last).as_millis());
    stats.sampled = Some(now);
    let cpu = cpu_ms();
    let delta = cpu
        .zip(stats.cpu_ms)
        .map(|(next, last)| next.saturating_sub(last));
    stats.cpu_ms = cpu;
    let frames = pending.frames.take_top(5);
    let ticks = pending.events.take_top(32);
    let machine = super::diag_machine::read();
    let state = machine.map(|now| now.since(stats.machine));
    stats.machine = machine;
    let line = super::diag_activity::line(delta, &frames, &ticks)
        .map(|line| format!("{line} {}", state.unwrap_or_default()));
    let next = policy();
    let policy = super::diag_activity::changed(&mut stats.policy, next);
    if let Some(policy) = policy {
        super::diag_sink::emit_line(policy);
    }
    if let Some(line) = line {
        super::diag_sink::emit_line(format!("{line} interval_ms={interval:?}"));
    }
    // `[dirty]`: строки кода, заказавшие перерисовку окна; `[gpu]`: из чего
    // складывался кадр — число и площадь примитивов по видам
    // (без видеокарты цена кадра пропорциональна закрашенной площади).
    let dirty = gpui::dirty_sources::take_top(10);
    if !dirty.is_empty() {
        super::diag_sink::emit_line(format!("[dirty] {dirty:?}"));
    }
    if let Some(gpu) = instrumentation.batches.take_line() {
        super::diag_sink::emit_line(gpu);
    }
    super::diag_views::report(now);
    super::diag_outbox::report(now);
}

fn flag(name: &str) -> Option<bool> {
    match crate::environment::var(name).ok().as_deref() {
        Some("1") => Some(true),
        Some("0") => Some(false),
        _ => None,
    }
}
pub(super) fn frame_rate(id: &str) -> i32 {
    let rate = if crate::win_integration::reduce_motion() {
        60
    } else {
        120
    };
    super::diag_sink::emit_line(format!(
        "[boot] view={id:?} windowless_frame_rate={rate} cef_software={}",
        super::sw_mode()
    ));
    rate
}
fn policy() -> String {
    let reduce = crate::win_integration::reduce_motion();
    let forced = flag("KAMIN_REDUCE_MOTION");
    let (remote, animation) = system_policy();
    format!(
        "[motion] reduce={reduce} source={} rdp={remote:?} client_area_animation={animation:?} force_reduce={forced:?} force_sw_render={:?} cef_force_sw_present={} prepaint_prof={:?}",
        if forced.is_some() { "env" } else { "rdp" },
        flag("KAMIN_FORCE_SW_RENDER"),
        crate::environment::var_os("KAMIN_CEF_FORCE_SW").is_some(),
        flag("KAMIN_PREPAINT_PROF")
    )
}

#[cfg(windows)]
fn system_policy() -> (Option<bool>, Option<bool>) {
    use windows::Win32::UI::WindowsAndMessaging::*;
    let mut enabled = windows::core::BOOL::default();
    unsafe {
        let animation = SystemParametersInfoW(
            SPI_GETCLIENTAREAANIMATION,
            0,
            Some((&mut enabled as *mut windows::core::BOOL).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
        .ok()
        .map(|_| enabled.as_bool());
        (Some(GetSystemMetrics(SM_REMOTESESSION) != 0), animation)
    }
}
#[cfg(not(windows))]
fn system_policy() -> (Option<bool>, Option<bool>) {
    (None, None)
}

#[cfg(windows)]
fn cpu_ms() -> Option<u64> {
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
    let (mut creation, mut exit, mut kernel, mut user) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    unsafe {
        GetProcessTimes(
            GetCurrentProcess(),
            &mut creation,
            &mut exit,
            &mut kernel,
            &mut user,
        )
        .ok()?;
    }
    let ticks = |time: FILETIME| ((time.dwHighDateTime as u64) << 32) | time.dwLowDateTime as u64;
    Some((ticks(kernel) + ticks(user)) / 10_000)
}
#[cfg(not(windows))]
fn cpu_ms() -> Option<u64> {
    None
}

fn sample_due(last: Option<Instant>, now: Instant) -> bool {
    last.is_none_or(|at| now.saturating_duration_since(at) >= Duration::from_secs(1))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn while_a_snapshot_is_processed_input_goes_to_the_next_one() {
        let counts = Mutex::new(Pending::default());
        counts.lock().unwrap().events.add("press");
        let mut sample = drain(&counts).unwrap();
        counts.try_lock().unwrap().events.add("release");
        assert_eq!(sample.events.take_top(1), vec![("press".into(), 1)]);
        assert_eq!(
            drain(&counts).unwrap().events.take_top(1),
            vec![("release".into(), 1)]
        );
        assert!(drain(&counts).unwrap().events.take_top(1).is_empty());
    }

    #[test]
    fn sampling_waits_a_full_second_even_when_the_pump_is_woken_repeatedly() {
        let at = Instant::now();
        assert!(sample_due(None, at));
        assert!(!sample_due(Some(at), at));
        assert!(!sample_due(Some(at), at + Duration::from_millis(999)));
        assert!(sample_due(Some(at), at + Duration::from_secs(1)));
        assert!(sample_due(Some(at), at + Duration::from_secs(3)));
    }
}
