//! Ownership must be durable. Explorer, Installed apps and shortcuts are repairable.
use anyhow::{Context, Result, ensure};
use std::path::Path;

#[cfg(windows)]
fn set(subkey: &str, name: &str, value: &str) -> Result<()> {
    use windows::{
        Win32::System::Registry::{HKEY_CURRENT_USER, REG_SZ, RegSetKeyValueW},
        core::HSTRING,
    };
    let wide = HSTRING::from(value);
    let bytes = u32::try_from((wide.len() + 1) * 2)?;
    // SAFETY: all strings live through the call, REG_SZ size includes the terminator.
    unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            &HSTRING::from(subkey),
            &HSTRING::from(name),
            REG_SZ.0,
            Some(wide.as_ptr().cast()),
            bytes,
        )
    }
    .ok()
    .with_context(|| format!("write {subkey} {name}"))
}
#[cfg(not(windows))]
fn set(_subkey: &str, _name: &str, _value: &str) -> Result<()> {
    anyhow::bail!("Windows only")
}

// Without InstallDir the updater can target the wrong installation. Without
// the digest, a subsequent repair can misclassify foreign data as ours.
pub fn bind(name: &str, value: &str) -> Result<()> {
    set(r"Software\KaminIDE-GPUI", name, value)
}

fn explorer(exe: &str) -> Result<()> {
    for base in [
        r"Software\Classes\Directory\shell\OpenWithKaminIDE",
        r"Software\Classes\Directory\Background\shell\OpenWithKaminIDE",
    ] {
        set(
            &format!(r"{base}\command"),
            "",
            &format!("\"{exe}\" \"%V\""),
        )?;
        set(base, "Icon", exe)?;
        set(base, "", "Open with KaminIDE")?;
    }
    #[cfg(windows)]
    {
        use windows::{
            Win32::{
                Foundation::ERROR_FILE_NOT_FOUND,
                System::Registry::{HKEY_CURRENT_USER, RegDeleteKeyValueW},
            },
            core::w,
        };
        // SAFETY: reset the shell's repair hint, never the context menu itself.
        let status = unsafe {
            RegDeleteKeyValueW(
                HKEY_CURRENT_USER,
                w!("Software\\Classes\\Directory\\shell\\OpenWithKaminIDE"),
                w!("_Fingerprint"),
            )
        };
        if status != ERROR_FILE_NOT_FOUND {
            status.ok()?;
        }
    }
    Ok(())
}

fn installed_apps(dir: &Path, exe: &str, version: &str) -> Result<()> {
    const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\KaminIDE-GPUI";
    let setup = dir.join(crate::retired::SETUP);
    set(
        KEY,
        "UninstallString",
        &format!("\"{}\" /uninstall", setup.display()),
    )?;
    set(KEY, "DisplayName", "KaminIDE")?;
    set(KEY, "DisplayVersion", version)?;
    set(KEY, "Publisher", "dykamino.studio")?;
    set(KEY, "DisplayIcon", exe)
}

fn shortcuts(dir: &Path) -> Result<()> {
    let script = crate::shortcuts::creation_script(dir);
    let code = crate::steps::quiet(
        "powershell",
        &["-NoProfile", "-NonInteractive", "-Command", &script],
    )?;
    ensure!(code == 0, "shortcut helper exited with code {code}");
    Ok(())
}

pub fn finish(dir: &Path, version: &str) -> Option<String> {
    let exe = dir.join(crate::retired::APP).display().to_string();
    notice(
        [
            ("меню Проводника", explorer(&exe)),
            (
                "запись в списке приложений Windows",
                installed_apps(dir, &exe, version),
            ),
            ("ярлыки на рабочем столе и в меню «Пуск»", shortcuts(dir)),
        ],
        crate::steps::klog,
    )
}

fn notice(results: [(&str, Result<()>); 3], mut log: impl FnMut(&str)) -> Option<String> {
    let mut failed = Vec::new();
    for (label, result) in results {
        if let Err(error) = result {
            log(&format!("optional setup step failed ({label}): {error:#}"));
            failed.push(label);
        }
    }
    (!failed.is_empty()).then(||format!("KaminIDE установлен. Не удалось настроить {}. Для восстановления снова запустите установщик.",failed.join(", ")))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hung_helper_finishes_with_repair_notice() {
        let never = crate::bounded::wait::<()>(std::time::Duration::ZERO, || Ok(None));
        let mut logged = String::new();
        let message = notice(
            [
                ("Explorer", Ok(())),
                ("Apps", Ok(())),
                ("shortcuts", never.map_err(Into::into)),
            ],
            |s| logged.push_str(s),
        )
        .unwrap();
        assert!(logged.contains("timed out"));
        assert!(message.contains("shortcuts") && !message.contains("Explorer"));
        assert!(message.contains("восстановления"));
    }
}
