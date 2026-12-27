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
    let hash = registered("Inventory")?.context("Missing inventory")?;
    let mut old = Receipt::load(&dir, &hash)?;
    let own = crate::retired::fingerprint(&me)?;
    old.files
        .remove(std::path::Path::new(SETUP))
        .context("Unknown uninstaller")?;
    crate::procs::kill_in(&dir, &crate::unlock::IMAGES, &old);
    let mut left = Receipt::default();
    old.retire(&mut left);
    ensure!(
        left.files.is_empty(),
        "Some files are busy. Retry uninstall."
    );
    Receipt::load(&dir, &hash)?;
    fs::remove_file(dir.join(LIST))?;
    for (key, folder) in [("DesktopLink", "Desktop"), ("ProgramsLink", "Programs")] {
        if let Some(hash) = registered(key)? {
            let script = r#"
                $link=Join-Path ([Environment]::GetFolderPath($env:KAMIN_LINK_FOLDER)) 'KaminIDE.lnk'
                if ((Get-FileHash -LiteralPath $link).Hash -eq $env:KAMIN_LINK_HASH) {
                    Remove-Item -LiteralPath $link
                }"#;
            let _ = quiet_cmd(
                "powershell",
                &["-NoProfile", "-NonInteractive", "-Command", script],
            )
            .env("KAMIN_LINK_FOLDER", folder)
            .env("KAMIN_LINK_HASH", hash)
            .status();
        }
    }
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
    let script = r#"
        Start-Sleep -Seconds 3
        $p=$env:KAMIN_REMOVE_STUB
        for ($item=Get-Item -LiteralPath $p; $item; $item=$item.Parent) {
          if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 1 }
          if ($item -is [IO.FileInfo]) { $item=$item.Directory; if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 1 } }
        }
        if ((Get-FileHash -LiteralPath $p).Hash -eq $env:KAMIN_STUB_SHA) {
          [IO.File]::Delete($p)
          if ($env:KAMIN_REMOVE_ROOT -eq 'true') { [IO.Directory]::Delete([IO.Path]::GetDirectoryName($p), $false) }
        }"#;
    quiet_cmd(
        "powershell",
        &["-NoProfile", "-NonInteractive", "-Command", script],
    )
    .env("KAMIN_REMOVE_ROOT", old.created_root.to_string())
    .env("KAMIN_REMOVE_STUB", me)
    .env("KAMIN_STUB_SHA", own)
    .spawn()?;
    Ok(())
}
