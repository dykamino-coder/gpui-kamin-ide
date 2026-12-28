//! Совместимость с установками до перечня и восстановление после обрыва.
use crate::retired::{LIST, Receipt, metadata, ordinary, validate_root};
use anyhow::Result;
use std::path::Path;

pub fn inventory(dir: &Path, hash: Option<&str>, installing: bool) -> Result<Receipt> {
    validate_root(dir)?;
    if let Some(list) = hash.and_then(|h| Receipt::load(dir, h).ok()) {
        return Ok(list);
    }
    let root = dir.canonicalize()?;
    let path = root.join(LIST);
    if installing && metadata(&path)?.is_some() {
        crate::preserve::archive(&root, &path)?;
    }
    // An unreadable, stale or missing record grants no file ownership.
    Ok(Receipt {
        root,
        created_root: true,
        ..Default::default()
    })
}

// Проверяем по одному компоненту. Даже для висячей ссылки отодвигается
// сама запись, следующий компонент за ней не читается.
pub fn clear_links(root: &Path, name: &Path) -> Result<()> {
    let mut path = root.to_owned();
    for c in name.components() {
        path.push(c);
        let Some(meta) = metadata(&path)? else { break };
        if !ordinary(&meta) || (path != root.join(name) && !meta.is_dir()) {
            crate::preserve::archive(&root, &path)?;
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
