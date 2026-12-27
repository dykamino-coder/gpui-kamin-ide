//! Шаги установки — порт NSIS-секции один в один, но без консольных окон:
//! все внешние процессы стартуют с CREATE_NO_WINDOW («3 консоли мигнули» —
//! жалоба юзера на ExecWait).

use anyhow::{Context, Result};
use std::path::Path;
use std::process::Command;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Лог, совместимый с NSIS-эпохой: %TEMP%\kaminide-install.log, append.
pub fn klog(msg: &str) {
    use std::io::Write as _;
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(std::env::temp_dir().join("kaminide-install.log"))
    {
        let _ = writeln!(f, "[{}] {msg}", env!("CARGO_PKG_VERSION"));
    }
}

pub(crate) fn quiet(cmd: &str, args: &[&str]) -> Result<i32> {
    let st =
        crate::bounded::status(&mut quiet_cmd(cmd, args)).with_context(|| format!("run {cmd}"))?;
    Ok(st.code().unwrap_or(-1))
}

/// Команда с подавленным консольным окном — ЕДИНСТВЕННЫЙ способ порождать
/// процессы в инсталлере (юзер: «много консолей вспыхивало»). reg-query и
/// tasklist раньше звались напрямую и мигали окнами.
pub(crate) fn quiet_cmd(cmd: &str, args: &[&str]) -> Command {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt as _;
    let mut c = Command::new(cmd);
    c.args(args);
    #[cfg(windows)]
    c.creation_flags(CREATE_NO_WINDOW);
    c
}

pub fn in_job() -> bool {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::JobObjects::IsProcessInJob;
        use windows::Win32::System::Threading::GetCurrentProcess;
        let mut in_job = windows::core::BOOL(0);
        IsProcessInJob(GetCurrentProcess(), None, &mut in_job).is_ok() && in_job.as_bool()
    }
    #[cfg(not(windows))]
    false
}

/// Пересоздать себя вне Job: CREATE_BREAKAWAY_FROM_JOB + DETACHED.
pub fn respawn_breakaway(args: &[String]) -> Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        const DETACH: u32 = 0x8 | 0x200;
        const BREAKAWAY: u32 = 0x0100_0000;
        let exe = std::env::current_exe()?;
        Command::new(exe)
            .args(args)
            .arg("/KAMINTRAMP")
            .creation_flags(DETACH | BREAKAWAY | CREATE_NO_WINDOW)
            .spawn()
            .context("breakaway spawn")?;
        Ok(())
    }
    #[cfg(not(windows))]
    anyhow::bail!("windows only")
}

/// Установка с колбэком прогресса 0..100 (окно рисует полосу).
pub fn install_with_progress(
    dir: &Path,
    version: &str,
    old: &crate::retired::Receipt,
    legacy: bool,
    progress: impl Fn(u8),
) -> Result<()> {
    klog("install section start");
    progress(3);
    // Только процессы этой установки (по пути exe), не все одноимённые.
    let report = crate::procs::kill_in(dir, &crate::unlock::IMAGES, old);
    klog(&format!("kill in {}: {report}", dir.display()));
    // Завершение возвращается раньше, чем процесс выгрузит свои DLL.
    // 2026-10-14: measured 22.4 s from `taskkill /F` until the last
    // kaminide-gpui.exe disappeared (CEF/GPU teardown); 20 s was too short and
    // the install fell back to the old version.
    let gone = crate::unlock::wait_processes_gone(dir, 30);
    klog(&format!("taskkill done (processes gone: {gone})"));
    progress(8);

    // Реальное освобождение файлов (DLP держит хэндлы): каждый exe/dll должен
    // открываться на запись. Переименование главного exe не годится как проба —
    // Windows разрешает его и у работающего процесса (см. `unlock`).
    // 2026-10-14 (acceptance 1.0.70): a killed IDE stayed alive > 90 s with
    // chrome_elf.dll mapped, so waiting can never be enough. Wait a little for
    // the normal case, then go on: `payload::unpack_to` moves a busy file aside
    // and writes the new one.
    let mut locked = None;
    for attempt in 1..=15u32 {
        locked = crate::unlock::first_locked(old);
        if locked.is_none() {
            klog(&format!("unlocked on attempt {attempt}"));
            break;
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
    if let Some(p) = locked {
        klog(&format!(
            "still locked after 15s, moving busy files aside: {}",
            p.display()
        ));
    }
    progress(15);

    crate::registration::bind("InstallDir", &dir.display().to_string())?;
    let start = std::time::Instant::now();
    crate::payload::unpack_to(old, legacy, version, |hash| {
        crate::registration::bind("Inventory", hash)
    })?;
    klog(&format!("unpack and inventory {:?}", start.elapsed()));
    progress(88);
    if let Some(note) = crate::registration::finish(dir, version) {
        klog(&note);
        let _ = crate::ui::NOTICE.set(note);
    }
    progress(98);
    Ok(())
}
/// Перезапуск приложения: сами (мы вне Job после трамплина) + проверка
/// живости с ретраями («у всех умерло, со второго раза запустилось»).
pub fn relaunch_app(dir: &Path) {
    let exe = dir.join("kaminide-gpui.exe");
    for attempt in 1..=3u32 {
        let mut c = Command::new(&exe);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt as _;
            c.creation_flags(0x8 | 0x200); // DETACHED | NEW_PROCESS_GROUP
        }
        let ok = c.spawn().is_ok();
        std::thread::sleep(std::time::Duration::from_secs(3));
        // Чужая одноимённая копия не должна засчитываться как перезапуск.
        let alive = crate::procs::any_in(dir, &["kaminide-gpui.exe"]);
        klog(&format!(
            "relaunch attempt {attempt} spawn={ok} alive={alive}"
        ));
        if alive {
            return;
        }
    }
    klog("relaunch failed ×3");
}
