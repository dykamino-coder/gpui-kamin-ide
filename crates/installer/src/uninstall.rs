//! Удаляем только файлы проверенной установки. Старые версии без списка остаются.
use crate::{
    location::{registered, same_copy},
    retired::{LIST, Receipt, SETUP},
    steps::{quiet, quiet_cmd},
};
use anyhow::{Context, Result, ensure};
use std::{fs, path::PathBuf};

pub fn run(silent: bool) -> Result<()> {
    let dir = PathBuf::from(registered("InstallDir")?.context("Missing installation")?);
    let me = std::env::current_exe()?;
    same_copy(&dir, &me)?;
    ensure!(
        me.file_name() == Some(SETUP.as_ref()),
        "Not the registered uninstaller"
    );
    let hash = registered("Inventory")?;
    let mut old = crate::recovery::inventory(&dir, hash.as_deref(), false)?;
    let own = crate::retired::fingerprint(&me)?;
    let recorded_stub = old.files.remove(std::path::Path::new(SETUP));
    crate::procs::kill_in(&dir, &crate::unlock::IMAGES, &old);
    retire_after_wait(&old, || {
        crate::unlock::wait_processes_gone(&dir, 30);
    })?;
    if let Some(h) = &old.binding {
        Receipt::load(&dir, h)?;
        fs::remove_file(dir.join(LIST))?;
    }
    let links = r#"
      $w=New-Object -ComObject WScript.Shell
      foreach ($folder in @('Programs','Desktop')){
        $p=[Environment]::GetFolderPath($folder)
        if (!$p){continue}
        $link=Join-Path $p 'KaminIDE.lnk'
        if (!(Test-Path -LiteralPath $link) -or ((Get-Item -LiteralPath $link).Attributes -band [IO.FileAttributes]::ReparsePoint)){continue}
        if ($w.CreateShortcut($link).TargetPath -eq $env:KAMIN_LINK_TARGET) {
            Remove-Item -LiteralPath $link
        }
      }"#;
    let _ = crate::bounded::status(
        quiet_cmd(
            "powershell",
            &["-NoProfile", "-NonInteractive", "-Command", links],
        )
        .env("KAMIN_LINK_TARGET", dir.join(crate::retired::APP)),
    );
    for key in [
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\KaminIDE-GPUI",
        r"HKCU\Software\Classes\Directory\shell\OpenWithKaminIDE",
        r"HKCU\Software\Classes\Directory\Background\shell\OpenWithKaminIDE",
        r"HKCU\Software\KaminIDE-GPUI",
    ] {
        let _ = quiet("reg", &["delete", key, "/f"]);
    }
    let _ = crate::ui::show_remaining(&dir, &me, silent);
    // Путь передаётся как данные. Сверяем отпечаток после освобождения образа.
    if recorded_stub.as_ref() != Some(&own) {
        return Ok(());
    }
    let tmp = std::env::temp_dir();
    let mut cleanup = stub_command(&dir.join(SETUP), &own, &tmp);
    cleanup
        .env("KAMIN_REMOVE_ROOT", old.created_root.to_string())
        .env("KAMIN_CHECK_INVENTORY", old.binding.is_some().to_string())
        .spawn()?;
    Ok(())
}

pub fn retire_after_wait(old: &Receipt, wait: impl FnOnce()) -> Result<()> {
    wait();
    let mut left = Receipt::default();
    old.retire(&mut left)?;
    ensure!(
        left.files.is_empty(),
        "Some files are busy. Retry uninstall."
    );
    Ok(())
}
pub fn failed(error: &anyhow::Error) {
    #[cfg(windows)]
    {
        use windows::{
            Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MessageBoxW},
            core::{HSTRING, w},
        };
        let text = format!("Could not uninstall KaminIDE. {error:#}");
        // SAFETY: both strings live until the dialog closes.
        unsafe {
            let _ = MessageBoxW(None, &HSTRING::from(text), w!("KaminIDE"), MB_ICONERROR);
        }
    }
}

fn stub_command(
    path: &std::path::Path,
    hash: &str,
    temp: &std::path::Path,
) -> std::process::Command {
    let mut cmd = quiet_cmd(
        "powershell.exe",
        &[
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            include_str!("remove_stub.ps1"),
        ],
    );
    cmd.current_dir(temp)
        .env("KAMIN_REMOVE_LOG", temp.join("kaminide-install.log"))
        .env("KAMIN_REMOVE_STUB", path)
        .env("KAMIN_REMOVE_ROOT", "false")
        .env("KAMIN_STUB_SHA", hash)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    cmd
}

#[cfg(all(windows, test))]
#[test]
fn cleanup_retries_busy_stub_and_refuses_replacement() {
    use std::os::windows::fs::OpenOptionsExt;
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join(SETUP);
    fs::write(&file, "original").unwrap();
    let hash = crate::retired::fingerprint(&file).unwrap();
    let mut cmd = stub_command(&file, &hash, temp.path());
    fs::write(&file, "replacement").unwrap();
    assert!(!crate::bounded::status(&mut cmd).unwrap().success());
    assert_eq!(fs::read(&file).unwrap(), b"replacement");
    fs::write(&file, "original").unwrap();
    let locked = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&file)
        .unwrap();
    let release = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(2));
        drop(locked);
    });
    assert!(crate::bounded::status(&mut cmd).unwrap().success());
    release.join().unwrap();
    assert!(!file.exists());
}
