//! Установка владеет только файлами со сверенными отпечатками и своими папками.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Component, Path, PathBuf},
};

pub const LIST: &str = ".kamin-installed.json";
pub const SETUP: &str = "kaminide-setup.exe";
pub const APP: &str = "kaminide-gpui.exe";
#[derive(Serialize, Deserialize, Default, Clone)]
pub struct Receipt {
    #[serde(skip)]
    pub legacy: bool,
    pub installing: bool,
    /// Intent only. Only files from a completed installation carry a digest in files.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub planned: BTreeSet<PathBuf>,
    pub root: PathBuf,
    pub created_root: bool,
    #[serde(skip)]
    pub binding: Option<String>,
    pub files: BTreeMap<PathBuf, String>,
    /// Recorded when the package publishes a program image. Never inferred on removal.
    #[serde(default)]
    pub programs: BTreeSet<PathBuf>,
    pub dirs: BTreeSet<PathBuf>,
}

pub fn fingerprint(path: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    io::copy(&mut fs::File::open(path)?, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

pub fn ordinary(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    !meta.is_symlink()
}

pub fn validate_root(root: &Path) -> Result<()> {
    ensure!(
        root.is_absolute() && root.file_name().is_some(),
        "Expected an installation directory"
    );
    ensure!(
        !root.components().any(|c| matches!(c, Component::ParentDir)),
        "Invalid directory"
    );
    if root.try_exists()? {
        let target = root.canonicalize()?;
        ensure!(
            target.is_dir() && target.file_name().is_some(),
            "Invalid installation root"
        );
    }
    Ok(())
}
pub fn metadata(path: &Path) -> io::Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(m) => Ok(Some(m)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}
pub fn valid_name(rel: &Path) -> Result<()> {
    ensure!(rel.file_name().is_some() && rel.components().all(|c| matches!(c,Component::Normal(n) if n.to_str().is_some_and(|s| !s.contains(':') && !s.ends_with([' ','.'])))), "Invalid installation entry");
    Ok(())
}
pub fn existing(root: &Path, rel: &Path) -> Result<Option<PathBuf>> {
    valid_name(rel)?;
    let mut p = root.to_owned();
    for c in rel.components() {
        p.push(c);
        let Some(m) = metadata(&p)? else {
            return Ok(None);
        };
        ensure!(ordinary(&m), "Refusing link {}", p.display());
    }
    Ok(Some(p))
}

impl Receipt {
    pub fn load(dir: &Path, expected: &str) -> Result<Self> {
        validate_root(dir)?;
        let file = existing(dir, LIST.as_ref())?.context("Missing installation inventory")?;
        let bytes = fs::read(file)?;
        let digest = format!("{:x}", Sha256::digest(&bytes));
        ensure!(
            expected.split('|').any(|h| h.eq_ignore_ascii_case(&digest)),
            "Changed installation inventory"
        );
        let mut list: Self = serde_json::from_slice(&bytes)?;
        list.binding = Some(digest);
        ensure!(
            list.root == dir.canonicalize()?,
            "Installation directory changed"
        );
        // Older interrupted runs mixed empty placeholders into the confirmed map.
        list.files.retain(|_, digest| !digest.is_empty());
        ensure!(
            list.files
                .values()
                .all(|h| h.len() == 64 && h.bytes().all(|c| c.is_ascii_hexdigit())),
            "Invalid file digest"
        );
        ensure!(
            list.programs.iter().all(|p| list.files.contains_key(p)),
            "Missing program record"
        );
        for p in list.files.keys().chain(&list.dirs).chain(&list.planned) {
            valid_name(p)?;
        }
        Ok(list)
    }
    // Пропавшие файлы и изменённые документы больше не принадлежат установщику.
    pub fn retire(&self, keep: &mut Self) {
        if validate_root(&self.root).is_err() {
            return;
        }
        let kept = keep
            .files
            .keys()
            .map(|f| crate::procs::path_key(f))
            .collect::<BTreeSet<_>>();
        for (rel, hash) in &self.files {
            if keep.files.contains_key(rel)
                || (cfg!(windows) && kept.contains(&crate::procs::path_key(rel)))
            {
                continue;
            }
            if let Ok(Some(file)) = existing(&self.root, rel)
                && !hash.is_empty()
                && (self.programs.contains(rel) || fingerprint(&file).as_ref().ok() == Some(hash))
                && fs::remove_file(file).is_err()
            {
                keep.files.insert(rel.clone(), hash.clone());
            }
        }
        for rel in self.dirs.iter().rev() {
            if let Ok(Some(dir)) = existing(&self.root, rel)
                && fs::remove_dir(dir).is_err()
            {
                keep.dirs.insert(rel.clone());
            }
        }
    }
}
#[cfg(test)]
#[path = "receipt_tests.rs"]
mod tests;
