//! Take an old file out of circulation without ever overwriting a destination.
//! Retain one prior file until publication so a rejected write can roll back.
use crate::{
    preserve,
    retired::{Receipt, existing},
};
use anyhow::{Context, Result};
use std::{
    fs::File,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

pub struct Previous {
    path: PathBuf,
    checked: Option<(File, String)>,
}

fn set_aside(root: &Path, path: &Path) -> Result<PathBuf> {
    static INDEX: AtomicU64 = AtomicU64::new(0);
    loop {
        let n = INDEX.fetch_add(1, Ordering::Relaxed);
        let temp = root.join(format!(".kamin-old-{}-{n}", std::process::id()));
        if crate::retired::metadata(&temp)?.is_none() {
            preserve::move_new(path, &temp)
                .with_context(|| format!("Cannot move {} aside", path.display()))?;
            return Ok(temp);
        }
    }
}

impl Previous {
    /// `fresh`: digest of the file that comes in its place. With the same bytes nothing is lost.
    pub fn take(plan: &Receipt, name: &Path, fresh: &str) -> Result<Option<Self>> {
        let root = &plan.root;
        let Some(current) = existing(root, name)? else {
            return Ok(None);
        };
        let recorded = plan.files.get(name).map_or("", String::as_str);
        if !current.is_file() {
            let path = preserve::archive(root, &current)?;
            return Ok(Some(Self {
                path,
                checked: None,
            }));
        }
        // Check the exact file moved out of the way, not a prior occupant.
        // Nothing is published until a divergent file is safe in the archive.
        let path = crate::recovery::retry(
            || set_aside(root, &current),
            |ms| std::thread::sleep(std::time::Duration::from_millis(ms)),
        )?;
        let checked = preserve::verified(&path, &[recorded, fresh]);
        if checked.is_some() {
            return Ok(Some(Self { path, checked }));
        }
        match crate::recovery::retry(
            || preserve::archive_as(root, &path, name),
            |ms| std::thread::sleep(std::time::Duration::from_millis(ms)),
        ) {
            Ok(path) => Ok(Some(Self {
                path,
                checked: None,
            })),
            Err(error) => {
                preserve::move_new(&path, &current).with_context(|| {
                    format!(
                        "{error:#}. Could not restore {} from {}",
                        current.display(),
                        path.display()
                    )
                })?;
                Err(error)
            }
        }
    }

    pub fn restore(self, dest: &Path) -> Result<()> {
        drop(self.checked);
        preserve::move_new(&self.path, dest)
            .with_context(|| format!("Previous contents kept at {}", self.path.display()))
    }

    pub fn finish(self, next: &mut Receipt) -> Result<()> {
        if let Some((file, digest)) = self.checked
            && preserve::remove(file, &self.path).is_err()
        {
            let rel = self.path.strip_prefix(&next.root)?;
            next.files.insert(rel.into(), digest);
        }
        Ok(())
    }
}
