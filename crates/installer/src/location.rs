//! Место установки выбираем до распаковки, остановки программ и изменения реестра.
use crate::{
    retired::{self, APP},
    steps,
};
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[cfg(windows)]
pub fn registered(name: &str) -> Result<Option<String>> {
    use windows::{
        Win32::{
            Foundation::ERROR_FILE_NOT_FOUND,
            System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_SZ, RegGetValueW},
        },
        core::{HSTRING, w},
    };
    let mut buf = vec![0u16; 32768];
    let mut size = (buf.len() * 2) as u32;
    // SAFETY: size передаётся в байтах, буфер жив до возврата RegGetValueW.
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\KaminIDE-GPUI"),
            &HSTRING::from(name),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    if status == ERROR_FILE_NOT_FOUND {
        return Ok(None);
    }
    status.ok()?;
    let end = buf
        .iter()
        .position(|c| *c == 0)
        .context("Invalid registry string")?;
    Ok(Some(String::from_utf16(&buf[..end])?))
}
#[cfg(not(windows))]
pub fn registered(_: &str) -> Result<Option<String>> {
    anyhow::bail!("Windows only")
}

pub fn same_copy(dir: &Path, exe: &Path) -> Result<()> {
    retired::validate_root(dir)?;
    let parent = exe.parent().context("No setup parent")?;
    retired::validate_root(parent)?;
    ensure!(
        parent.canonicalize()? == dir.canonicalize()?,
        "Setup belongs to another installation"
    );
    Ok(())
}

fn has_app(dir: &Path) -> bool {
    retired::existing(dir, APP.as_ref())
        .ok()
        .flatten()
        .is_some_and(|p| p.is_file())
}

pub(crate) fn migrate(dir: &Path, saved: Option<&Path>, hash: Option<&str>) -> bool {
    saved == Some(dir)
        && hash.is_none()
        && matches!(retired::metadata(&dir.join(retired::LIST)), Ok(None))
        && has_app(dir)
}

pub fn choose(mut dir: PathBuf, registered: bool) -> Result<PathBuf> {
    retired::validate_root(&dir)?;
    if registered {
        return Ok(dir);
    }
    while dir.try_exists()? && fs::read_dir(&dir)?.next().transpose()?.is_some() {
        dir.push("KaminIDE");
        retired::validate_root(&dir)?;
    }
    Ok(dir)
}

pub fn install(updating: bool, downloaded: bool, version: &str) -> Result<PathBuf> {
    let saved = registered("InstallDir")?;
    let original = saved
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(crate::default_install_dir);
    let hash = registered("Inventory")?;
    if updating {
        same_copy(&original, &std::env::current_exe()?)?;
    }
    let dir = choose(original, saved.is_some())?;
    let _ = crate::ui::DESTINATION.set(dir.display().to_string());
    fs::create_dir_all(&dir)?;
    let legacy = migrate(&dir, saved.as_deref().map(Path::new), hash.as_deref());
    let mut old = crate::recovery::inventory(&dir, hash.as_deref(), true)?;
    old.legacy = legacy;
    // Only this running download, never every similarly named file in the directory.
    if updating && saved.is_some() {
        let me = std::env::current_exe()?;
        let name = me.file_name().context("Missing download name")?;
        let text = name.to_string_lossy();
        let old_download =
            hash.is_none() && text.starts_with("KaminIDE_") && text.ends_with("_x64-setup.exe");
        if old_download || (downloaded && text.starts_with("kamin-update-")) {
            same_copy(&dir, &me)?;
            retired::existing(&dir, name.as_ref())?.context("Missing download")?;
            old.files.insert(name.into(), retired::fingerprint(&me)?);
        }
    }
    steps::install_with_progress(&dir, version, &old, crate::ui::set_progress)?;
    Ok(dir)
}
