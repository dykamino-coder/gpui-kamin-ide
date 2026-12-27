//! Ожидание, пока файлы установленной версии реально освободятся.
//!
//! 2026-10-13 (приёмка 1.0.67): `/update` упал на `chrome_elf.dll` с
//! «Отказано в доступе», хотя лог писал «unlocked on attempt 1». Старая проба
//! переименовывала главный exe — но Windows разрешает переименовать exe
//! работающего процесса, поэтому проба проходила, пока процесс ещё жил и
//! держал загруженные DLL, а перезаписать загруженную DLL нельзя. Теперь:
//! ждём исчезновения процессов и пробуем открыть на запись каждый exe/dll.

use std::path::{Path, PathBuf};
use std::time::Duration;

/// Образы, которые установщик гасит перед распаковкой — только если их exe
/// лежит в обновляемом каталоге (`procs`, INC-2026-0075).
pub const IMAGES: [&str; 5] = [
    "kaminide-gpui.exe",
    "kaminhost.exe",
    "kaminide-web.exe",
    "kamin-jobrun.exe",
    // Grep tool search started by the extension host (ripgrep).
    "rg.exe",
];

/// Ждать (до `secs` секунд), пока процессы установленной копии в `dir` не
/// исчезнут. Одноимённые процессы из других каталогов ожидание не продлевают.
pub fn wait_processes_gone(dir: &Path, secs: u32) -> bool {
    for _ in 0..secs * 2 {
        if !crate::procs::any_in(dir, &IMAGES) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    false
}

/// Проверяем только образы из перечня установленной копии.
pub fn first_locked(old: &crate::retired::Receipt) -> Option<PathBuf> {
    old.files
        .keys()
        .filter(|p| {
            // The running downloader is itself a tracked file to retire later.
            let name = p.to_string_lossy().to_ascii_lowercase();
            if name.ends_with("-setup.exe") || name.starts_with("kamin-update-") {
                return false;
            }
            p.extension()
                .and_then(|v| v.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("dll") || e.eq_ignore_ascii_case("exe"))
        })
        .filter_map(|rel| crate::retired::existing(&old.root, rel).ok().flatten())
        .find(|p| std::fs::OpenOptions::new().write(true).open(p).is_err())
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn free_files_are_not_reported_locked() {
        let dir = std::env::temp_dir().join(format!("kamin-unlock-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.dll"), b"x").unwrap();
        std::fs::write(dir.join("notes.txt"), b"x").unwrap();
        let mut receipt = crate::retired::Receipt {
            root: dir.clone(),
            ..Default::default()
        };
        receipt.files.insert("a.dll".into(), String::new());
        assert_eq!(first_locked(&receipt), None);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_running_installer_in_the_app_dir_is_not_probed() {
        let dir = std::env::temp_dir().join(format!("kamin-unlock-self-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in [
            "kaminide-gpui.exe",
            "KaminIDE_1.0.69_x64-setup.exe",
            "kaminide-selfupdate.exe",
            "kaminide-setup.exe",
        ] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        // Hold the downloaded installer the way a running process would (no write share).
        let mut options = std::fs::OpenOptions::new();
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(0);
        }
        let held = options
            .read(true)
            .open(dir.join("KaminIDE_1.0.69_x64-setup.exe"))
            .unwrap();
        let mut receipt = crate::retired::Receipt {
            root: dir.clone(),
            ..Default::default()
        };
        receipt
            .files
            .insert("kaminide-gpui.exe".into(), String::new());
        receipt
            .files
            .insert("KaminIDE_1.0.69_x64-setup.exe".into(), String::new());
        assert_eq!(first_locked(&receipt), None);
        drop(held);
        std::fs::remove_dir_all(&dir).ok();
    }
}
