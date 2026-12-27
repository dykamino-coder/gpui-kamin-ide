//! Совместимость с установками до перечня и восстановление после обрыва.
use crate::retired::{APP, LIST, Receipt, SETUP, existing, metadata, ordinary, validate_root};
use anyhow::Result;
use std::{fs, path::Path};

const IMAGES: &[&str] = &[
    APP,
    SETUP,
    "runtime/kaminhost.exe",
    "kamin-jobrun.exe",
    "kamin-search.exe",
    "rg.exe",
    "kaminide-web.exe",
    "libcef.dll",
    "chrome_elf.dll",
    "d3dcompiler_47.dll",
    "dxcompiler.dll",
    "dxil.dll",
    "vk_swiftshader.dll",
    "vulkan-1.dll",
    "libEGL.dll",
    "libGLESv2.dll",
];

fn number(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit())
}
fn generated(name: &str) -> bool {
    if let Some(ver) = name
        .strip_prefix("KaminIDE_")
        .and_then(|s| s.strip_suffix("_x64-setup.exe"))
    {
        return ver.split('.').count() == 3 && ver.split('.').all(number);
    }
    let Some((base, suffix)) = name.rsplit_once(".kamin-old-") else {
        return false;
    };
    if base.is_empty() && suffix.len() == 6 && suffix.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return true;
    }
    (base.is_empty() || IMAGES.contains(&base))
        && suffix
            .split_once('-')
            .is_some_and(|(pid, i)| number(pid) && number(i))
}

pub fn inventory(dir: &Path, hash: Option<&str>, installing: bool) -> Result<Receipt> {
    validate_root(dir)?;
    let root = dir.canonicalize()?;
    let mut old = if let Some(list) = hash.and_then(|h| Receipt::load(dir, h).ok()) {
        list
    } else {
        if installing && metadata(&root.join(LIST))?.is_some() {
            crate::publish::preserve(&root.join(LIST))?;
        }
        let mut old = Receipt {
            legacy: true,
            root,
            ..Default::default()
        };
        if !installing {
            for &name in IMAGES {
                old.files.insert(name.into(), String::new());
            }
            old.dirs.insert("runtime".into());
        }
        old
    };
    old.created_root = true;
    if let Ok(entries) = fs::read_dir(&old.root) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            if !generated(&name.to_string_lossy()) {
                continue;
            }
            if let Ok(Some(p)) = existing(&old.root, Path::new(&name))
                && p.is_file()
            {
                old.files.insert(name.into(), String::new());
            }
        }
    }
    Ok(old)
}

// Проверяем по одному компоненту. Даже для висячей ссылки отодвигается
// сама запись, следующий компонент за ней не читается.
pub fn clear_links(root: &Path, name: &Path) -> Result<()> {
    let mut path = root.to_owned();
    for c in name.components() {
        path.push(c);
        let Some(meta) = metadata(&path)? else { break };
        if !ordinary(&meta) || (path != root.join(name) && !meta.is_dir()) {
            crate::publish::preserve(&path)?;
            break;
        }
    }
    Ok(())
}

pub fn retry<T, E>(
    mut attempt: impl FnMut() -> Result<T, E>,
    mut sleep: impl FnMut(u64),
) -> Result<T, E> {
    for delay in [100, 300, 600, 1000, 2000, 2500, 3500] {
        if let Ok(value) = attempt() {
            return Ok(value);
        }
        sleep(delay);
    }
    attempt()
}
