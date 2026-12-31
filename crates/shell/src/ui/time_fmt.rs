//! Формат времени — порт `renderer/utils/relative-time.ts`.
//!
//! У оригинала обе формы лежат в ОДНОМ модуле и используются вместе: строка
//! показывает относительное время, а подсказкой к ней — абсолютное. У нас они
//! были продублированы в панели логов и в списке сессий, причём подсказки в
//! сессиях не было вовсе.

/// `relativeTime`: now / 5m / 3h / 46d.
pub fn relative_secs(secs_ago: u64) -> String {
    if secs_ago < 60 {
        "now".into()
    } else if secs_ago < 3_600 {
        format!("{}m", secs_ago / 60)
    } else if secs_ago < 86_400 {
        format!("{}h", secs_ago / 3_600)
    } else {
        format!("{}d", secs_ago / 86_400)
    }
}

/// `relativeTime` от unix-миллисекунд (сессии отдают `lastOpened` в мс).
pub fn relative_ms(unix_ms: f64) -> String {
    relative_secs(secs_since(unix_ms))
}

/// `relativeTime` от `SystemTime` (записи системного лога).
pub fn relative_at(at: std::time::SystemTime) -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(at)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    relative_secs(secs)
}

/// `absoluteTime` (`dateStyle: medium, timeStyle: short` без локали) —
/// «YYYY-MM-DD HH:MM» местного времени от unix-секунд.
#[cfg(windows)]
pub fn absolute_unix(secs: u64) -> String {
    let t = calendar(secs, true);
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}",
        t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute
    )
}

/// Calendar day of a daily aggregate, which has no local time of day.
#[cfg(windows)]
pub(crate) fn utc_day(day: u32) -> String {
    let t = calendar(u64::from(day) * 86400, false);
    format!("{:04}-{:02}-{:02}", t.wYear, t.wMonth, t.wDay)
}

#[cfg(not(windows))]
pub(crate) fn utc_day(day: u32) -> String {
    format!("Day {day}")
}

#[cfg(windows)]
fn calendar(secs: u64, local_time: bool) -> windows::Win32::Foundation::SYSTEMTIME {
    use windows::Win32::Foundation::{FILETIME, SYSTEMTIME};
    use windows::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToTzSpecificLocalTime};
    // FILETIME считает сотни наносекунд с 1601 года.
    let ticks = (secs + 11_644_473_600) * 10_000_000;
    let file = FILETIME {
        dwLowDateTime: ticks as u32,
        dwHighDateTime: (ticks >> 32) as u32,
    };
    let (mut utc, mut local) = (SYSTEMTIME::default(), SYSTEMTIME::default());
    // SAFETY: только чтение и запись переданных структур.
    unsafe {
        if FileTimeToSystemTime(&file, &mut utc).is_ok()
            && local_time
            && SystemTimeToTzSpecificLocalTime(None, &utc, &mut local).is_ok()
        {
            return local;
        }
    }
    utc
}

#[cfg(not(windows))]
pub fn absolute_unix(secs: u64) -> String {
    format!("{secs} s")
}
/// `absoluteTime` от `SystemTime`.
pub fn absolute_at(at: std::time::SystemTime) -> String {
    let secs = at
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    absolute_unix(secs)
}

/// `absoluteTime` от unix-миллисекунд.
pub fn absolute_ms(unix_ms: f64) -> String {
    absolute_unix((unix_ms.max(0.0) / 1000.0) as u64)
}

/// Сколько секунд прошло с момента unix-мс (0, если он в будущем).
fn secs_since(unix_ms: f64) -> u64 {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0);
    ((now_ms - unix_ms).max(0.0) / 1000.0) as u64
}

#[cfg(all(test, windows))]
mod tests {
    use super::absolute_unix;

    #[test]
    fn a_tooltip_shows_the_clock_of_this_machine() {
        // 2026-07-01 12:30 UTC: смещение пояса кратно 15 минутам.
        let secs = 1_782_909_000;
        let shown = absolute_unix(secs);
        assert!(shown.starts_with("2026-07-01") || shown.starts_with("2026-07-02"));
        let command = format!(
            "[DateTimeOffset]::FromUnixTimeSeconds({secs}).LocalDateTime.ToString('yyyy-MM-dd HH:mm')"
        );
        let clock = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", &command])
            .output()
            .unwrap();
        assert_eq!(shown, String::from_utf8_lossy(&clock.stdout).trim());
    }
}
