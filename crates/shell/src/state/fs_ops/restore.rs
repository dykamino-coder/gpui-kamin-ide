//! Возврат по идентификатору, без выбора одноимённой версии по времени.
use crate::{disk_entry, events::FsUndo, file_undo::Receipt};
use std::{io, path::Path};

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub(crate) use windows::recycle;

const MISSING: &str = "The original item is no longer in the Recycle Bin.";

pub(crate) fn restore_from_trash(path: &str, receipt: &Receipt) -> Result<(), String> {
    let path = Path::new(path);
    match path.symlink_metadata() {
        Ok(_) => {
            return Err(format!(
                "{}. Free the name and try again.",
                super::taken(path)
            ));
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    if !path.parent().is_some_and(Path::is_dir) {
        return Err(
            "The original folder is missing or inaccessible. Restore it and try again.".into(),
        );
    }
    #[cfg(windows)]
    {
        windows::restore(path, receipt).map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    restore(path, receipt)
}

#[cfg(not(windows))]
pub(crate) fn recycle(path: &Path) -> io::Result<FsUndo> {
    let original = crate::file_undo::open(path)?;
    super::put(path)?;
    Ok(FsUndo::Delete(
        path.display().to_string(),
        Receipt {
            original: original.into(),
        },
    ))
}

#[cfg(not(windows))]
fn restore(path: &Path, receipt: &Receipt) -> Result<(), String> {
    // На freedesktop id указывает на info/<имя>.trashinfo. Открытый inode
    // не переиспользуется, даже если корзину уже очистили и имя заняли снова.
    let identity = disk_entry::info(&receipt.original).map_err(|e| e.to_string())?;
    let items = trash::os_limited::list().map_err(|e| e.to_string())?;
    let mut matches = items.into_iter().filter(|item| {
        if item.original_path() != path {
            return false;
        }
        let info = Path::new(&item.id);
        let Some((root, name)) = info.parent().and_then(Path::parent).zip(info.file_stem()) else {
            return false;
        };
        let data = root.join("files").join(name);
        crate::file_undo::open(&data)
            .and_then(|f| disk_entry::info(&f))
            .ok()
            == Some(identity)
    });
    let item = matches.next().ok_or(MISSING)?;
    if matches.next().is_some() {
        return Err("More than one matching item is in the trash.".into());
    }
    trash::os_limited::restore_all([item]).map_err(|e| e.to_string())
}
