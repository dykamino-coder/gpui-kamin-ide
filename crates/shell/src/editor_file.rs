//! Ограниченное чтение редактора и проверка исходных байтов при сохранении.

use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::io::{self, Read};
mod commit;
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

/// Stage bytes beside the resolved target. A missing path needs explicit consent.
pub(crate) fn save(path: &Path, text: &str, expected: Option<Revision>) -> io::Result<Save> {
    let mut options = OpenOptions::new();
    options.read(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(5); // Deny other writers but allow the atomic replacement.
    }
    let mut file = match options.open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            if expected.is_some() {
                return Ok(Save::Conflict(None));
            }
            commit::install(path, text.as_bytes(), None)?;
            return Ok(Save::Saved(Revision::of(text.as_bytes())));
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
    if expected != Some(previous) {
        return Ok(Save::Conflict(Some(previous)));
    }
    commit::install(path, text.as_bytes(), Some((&file, &original)))?;
    Ok(Save::Saved(Revision::of(text.as_bytes())))
}

#[cfg(test)]
mod tests;
