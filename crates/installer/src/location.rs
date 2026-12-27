//! Место установки выбираем до распаковки, остановки программ и изменения реестра.
use crate::{
    retired::{self, APP, LIST, Receipt},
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

pub fn choose(mut dir: PathBuf, registered: bool, inventory: bool) -> Result<PathBuf> {
    retired::validate_root(&dir)?;
    if inventory {
        ensure!(registered, "Missing InstallDir");
        return Ok(dir);
    }
    if registered && retired::existing(&dir, APP.as_ref())?.is_some_and(|p| p.is_file()) {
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
        ensure!(saved.is_some(), "Unregistered update");
        same_copy(&original, &std::env::current_exe()?)?;
        ensure!(
            hash.is_some()
                || retired::existing(&original, APP.as_ref())?.is_some_and(|p| p.is_file()),
            "Missing application"
        );
    }
    let dir = choose(original, saved.is_some(), hash.is_some())?;
    let _ = crate::ui::DESTINATION.set(dir.display().to_string());
    let created_root = !dir.try_exists()?;
    fs::create_dir_all(&dir)?;
    let legacy = saved.is_some() && hash.is_none() && dir.join(APP).is_file();
    let mut old = match hash {
        Some(h) if retired::existing(&dir, LIST.as_ref())?.is_some() => Receipt::load(&dir, &h)?,
        _ => Receipt {
            created_root,
            root: dir.canonicalize()?,
            ..Default::default()
        },
    };
    if legacy {
        old.files.insert(APP.into(), String::new());
    }
    if updating && downloaded {
        let me = std::env::current_exe()?;
        let name = me.file_name().context("Missing download name")?;
        ensure!(
            name.to_string_lossy().starts_with("kamin-update-"),
            "Unexpected download name"
        );
        retired::existing(&dir, name.as_ref())?.context("Missing download")?;
        old.files.insert(name.into(), retired::fingerprint(&me)?);
    }
    steps::install_with_progress(&dir, version, &old, legacy, crate::ui::set_progress)?;
    Ok(dir)
}
