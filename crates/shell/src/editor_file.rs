//! Ограниченное чтение редактора и проверка исходных байтов при сохранении.

use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, Write};
use std::path::Path;

const LIMIT: usize = 2_000_000;
const MARKER: &str = "\n\n… (truncated)";

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Revision {
    size: usize,
    digest: [u8; 32],
}

impl Revision {
    fn of(bytes: &[u8]) -> Self {
        Self {
            size: bytes.len(),
            digest: Sha256::digest(bytes).into(),
        }
    }
}

#[derive(Default, Clone)]
pub(crate) struct Document {
    pub text: String,
    /// Только полное чтение разрешает запись.
    pub base: Option<Revision>,
}

pub(crate) fn read(path: impl AsRef<Path>) -> io::Result<Document> {
    #[cfg(unix)]
    if !path.as_ref().metadata()?.is_file() {
        return Err(io::Error::other("Expected a regular file"));
    }
    let file = File::open(path)?;
    let info = file.metadata()?;
    if !info.is_file() {
        return Err(io::Error::other("Expected a regular file"));
    }
    let mut bytes = Vec::with_capacity(info.len().min(LIMIT as u64) as usize + MARKER.len());
    file.take(LIMIT as u64 + 1).read_to_end(&mut bytes)?;
    let preview = bytes.len() > LIMIT;
    if preview {
        bytes.truncate(LIMIT);
        if let Err(error) = std::str::from_utf8(&bytes)
            && error.error_len().is_none()
        {
            bytes.truncate(error.valid_up_to());
        }
    }
    let mut text = String::from_utf8(bytes)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.utf8_error()))?;
    let base = if preview {
        text.push_str(MARKER);
        None
    } else {
        Some(Revision::of(text.as_bytes()))
    };
    Ok(Document { text, base })
}

#[derive(Debug, PartialEq)]
pub(crate) enum Save {
    Saved(Revision),
    Conflict(Option<Revision>),
}

/// Проверяем и пишем через один дескриптор. Сохраняем ссылки и права файла.
/// None означает явное согласие восстановить отсутствующий файл.
pub(crate) fn save(path: &Path, text: &str, expected: Option<Revision>) -> io::Result<Save> {
    let mut options = OpenOptions::new();
    options.read(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // FILE_SHARE_READ, без подмены пути во время записи
    }
    let (mut file, created) = match options.open(path) {
        Ok(file) => (file, false),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            if expected.is_some() {
                return Ok(Save::Conflict(None));
            }
            (options.create_new(true).open(path)?, true)
        }
        Err(e) => return Err(e),
    };
    #[cfg(unix)]
    file.try_lock()?;
    let info = file.metadata()?;
    if !info.is_file() {
        return Err(io::Error::other("Expected a regular file"));
    }
    let limit = LIMIT.max(expected.map_or(0, |v| v.size));
    let mut original = Vec::with_capacity(info.len().min(limit as u64) as usize + 1);
    (&mut file)
        .take(limit as u64 + 1)
        .read_to_end(&mut original)?;
    if original.len() > limit {
        return Err(io::Error::other(
            "File grew beyond the editor limit. Changes kept in this tab.",
        ));
    }
    let previous = Revision::of(&original);
    if original == text.as_bytes() {
        return Ok(Save::Saved(previous));
    }
    if !created && expected != Some(previous) {
        return Ok(Save::Conflict(Some(previous)));
    }
    #[cfg(unix)]
    let check_path = || -> io::Result<()> {
        use std::os::unix::fs::MetadataExt;
        let current = path.metadata()?;
        if current.dev() != info.dev() || current.ino() != info.ino() {
            return Err(io::Error::other(
                "File replaced during save. Changes kept in this tab.",
            ));
        }
        Ok(())
    };
    #[cfg(unix)]
    check_path()?;
    let mut write = |bytes: &[u8]| -> io::Result<()> {
        file.rewind()?;
        file.write_all(bytes)?;
        file.set_len(bytes.len() as u64)
    };
    if let Err(error) = write(text.as_bytes()) {
        if let Err(rollback) = write(&original) {
            return Err(io::Error::other(format!(
                "{error}. Failed to restore original bytes: {rollback}"
            )));
        }
        return Err(error);
    }
    #[cfg(unix)]
    check_path()?;
    Ok(Save::Saved(Revision::of(text.as_bytes())))
}

#[cfg(test)]
mod tests;
