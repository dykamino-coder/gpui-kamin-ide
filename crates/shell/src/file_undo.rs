//! Each undo entry belongs to the project that started the operation.
//! Verify the current object again before moving it or sending it to the trash.
use crate::{
    disk_entry,
    events::{EdEvent, FsUndo, ShellEvent},
};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
};

#[derive(Clone)]
pub struct Record {
    pub(crate) project: String,
    action: FsUndo,
    object: Option<Object>,
}

#[derive(Clone)]
struct Object {
    identity: disk_entry::Info,
    size: u64,
    modified: std::time::SystemTime,
    revision: Option<[u8; 32]>,
}

impl Object {
    fn capture(file: &File, revision: Option<[u8; 32]>) -> io::Result<Self> {
        let meta = file.metadata()?;
        Ok(Self {
            identity: disk_entry::info(file)?,
            size: meta.len(),
            modified: meta.modified()?,
            revision,
        })
    }
}

pub(crate) fn open(path: &Path) -> io::Result<File> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_dir() && !meta.is_file() {
        return Err(io::Error::other("This entry cannot be safely undone"));
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(io::Error::other("Reparse points cannot be undone safely"));
        }
    }
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x02000000 | 0x00200000); // Backup semantics and open reparse point
    }
    options.open(path)
}

fn revision(path: &Path) -> io::Result<[u8; 32]> {
    let mut hash = Sha256::new();
    let mut pending = vec![path.to_path_buf()];
    while let Some(path) = pending.pop() {
        let file = open(&path)?;
        #[cfg(test)]
        let file = tests::Counted(file);
        let meta = file.metadata()?;
        hash.update(format!(
            "{:?} {:?} {:?}",
            path,
            disk_entry::info(&file)?,
            meta.modified()?
        ));
        if meta.is_dir() {
            let mut children = fs::read_dir(&path)?
                .map(|entry| entry.map(|e| e.path()))
                .collect::<Result<Vec<PathBuf>, _>>()?;
            children.sort();
            pending.extend(children);
        } else {
            hash.update(meta.len().to_le_bytes());
        }
    }
    Ok(hash.finalize().into())
}

fn target(op: &FsUndo) -> Option<&Path> {
    match op {
        FsUndo::Create(path)
        | FsUndo::Rename { to: path, .. }
        | FsUndo::Paste { dst: path, .. } => Some(Path::new(path)),
        FsUndo::Delete(..) | FsUndo::Blocked(_) => None,
    }
}

impl Record {
    /// Reuse the normal undo checks without touching the disk on the WebSocket thread.
    pub(crate) fn host_move(from: &str, to: &str, payload: &serde_json::Value) -> Option<Self> {
        let project = payload["project"].as_str()?.to_owned();
        let undo = &payload["undo"];
        let number = |key: &str| undo[key].as_str()?.parse::<u64>().ok();
        let index = number("index")?;
        if index == 0 || project.is_empty() {
            return None;
        }
        let identity = disk_entry::Info {
            device: number("device")?,
            index,
            links: number("links")?,
        };
        let modified = std::time::UNIX_EPOCH
            .checked_add(std::time::Duration::from_nanos(number("modified")?))?;
        Some(Self {
            project,
            action: FsUndo::Rename {
                from: from.into(),
                to: to.into(),
            },
            object: Some(Object {
                identity,
                size: number("size")?,
                modified,
                revision: None,
            }),
        })
    }
    pub(crate) fn barrier(&self) -> Option<&'static str> {
        if let FsUndo::Blocked(reason) = self.action {
            Some(reason)
        } else {
            None
        }
    }
    pub(crate) fn removal(&self) -> Option<&str> {
        match &self.action {
            FsUndo::Create(path)
            | FsUndo::Paste {
                dst: path,
                cut_src: None,
            } => Some(path),
            _ => None,
        }
    }
    pub(crate) fn capture(project: String, action: FsUndo) -> io::Result<Self> {
        let object = if let Some(path) = target(&action) {
            let file = open(path)?;
            // Moving the same object back does not discard its contents.
            // Only destructive undo needs a snapshot, including descendants.
            let revision = match &action {
                FsUndo::Rename { .. }
                | FsUndo::Paste {
                    cut_src: Some(_), ..
                } => None,
                _ => Some(revision(path)?),
            };
            Some(Object::capture(&file, revision)?)
        } else {
            None
        };
        Ok(Self {
            project,
            action,
            object,
        })
    }
    fn unchanged(&self) -> io::Result<bool> {
        match (target(&self.action), self.object.as_ref()) {
            (None, None) => Ok(true),
            (Some(path), Some(old)) => {
                let file = open(path)?;
                let props = file.metadata()?;
                if props.len() != old.size
                    || props.modified()? != old.modified
                    || disk_entry::info(&file)? != old.identity
                {
                    return Ok(false);
                }
                if matches!(self.action, FsUndo::Create(_)) {
                    if (props.is_file() && props.len() != 0)
                        || (props.is_dir() && fs::read_dir(path)?.next().is_some())
                    {
                        return Ok(false);
                    }
                }
                Ok(match old.revision {
                    Some(before) => revision(path)? == before,
                    None => true,
                })
            }
            _ => Ok(false),
        }
    }
    pub(crate) fn checked(self) -> Result<FsUndo, String> {
        if !self.unchanged().map_err(|e| match e.kind() {
            io::ErrorKind::NotFound => "The item was moved or removed.".to_string(),
            io::ErrorKind::PermissionDenied => {
                "Access denied. Check file permissions and try again.".to_string()
            }
            _ => format!("Could not check the item. {e}"),
        })? {
            return Err(
                "The original item was changed, moved or replaced. Nothing was removed.".into(),
            );
        }
        Ok(self.action)
    }
}

pub(crate) fn created(
    tx: &smol::channel::Sender<ShellEvent>,
    project: Option<&str>,
    path: &Path,
    file: File,
) {
    let Some(project) = project else { return };
    let capture = || -> io::Result<Record> {
        let action = FsUndo::Create(path.display().to_string());
        let props = file.metadata()?;
        let empty = if props.is_dir() {
            fs::read_dir(path)?.next().is_none()
        } else {
            props.len() == 0
        };
        if !empty || disk_entry::info(&file)? != disk_entry::info(&open(path)?)? {
            return Err(io::Error::other(
                "Created item changed before undo registration",
            ));
        }
        let revision = Some(revision(path)?);
        Ok(Record {
            project: project.into(),
            action,
            object: Some(Object::capture(&file, revision)?),
        })
    };
    register(tx, project, capture());
}

mod history;
pub(crate) use history::{Receipt, block, record, register};

#[cfg(test)]
mod tests;
