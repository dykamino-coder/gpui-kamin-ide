//! Намерение до первой замены, отпечатки за один проход, итоговый перечень.
use super::retired::{APP, LIST, Receipt, SETUP, existing, valid_name};
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};

pub struct Install {
    plan: Receipt,
    next: Receipt,
}

// Старая и новая привязки действуют по обе стороны атомарной замены перечня.
fn save(list: &mut Receipt, register: &mut impl FnMut(&str) -> Result<()>) -> Result<()> {
    let root = &list.root;
    let mut tmp = tempfile::NamedTempFile::new_in(root)?;
    let bytes = serde_json::to_vec(&list)?;
    tmp.write_all(&bytes)?;
    tmp.as_file().sync_all()?;
    let hash = format!("{:x}", Sha256::digest(bytes));
    let file = root.join(LIST);
    if let Some(old) = list.binding.as_deref() {
        Receipt::load(root, old)?;
        register(&format!("{old}|{hash}"))?;
        tmp.persist(file)?;
    } else {
        register(&hash)?;
        tmp.persist_noclobber(file)?;
    }
    list.binding = Some(hash);
    Ok(())
}

impl Install {
    pub fn begin(
        old: &Receipt,
        names: Vec<PathBuf>,
        mut register: impl FnMut(&str) -> Result<()>,
    ) -> Result<Self> {
        let mut plan = old.clone();
        plan.installing = true;
        plan.planned.clear();
        let mut next = Receipt {
            root: old.root.clone(),
            created_root: old.created_root,
            ..Default::default()
        };
        for required in [APP, SETUP] {
            ensure!(
                names.iter().any(|p| p == Path::new(required)),
                "Incomplete setup"
            );
        }
        for name in names {
            valid_name(&name)?;
            ensure!(
                name != Path::new(LIST)
                    && !crate::preserve::reserved(&name)
                    && plan.planned.insert(name.clone()),
                "Invalid payload name"
            );
            for parent in name
                .ancestors()
                .skip(1)
                .filter(|p| !p.as_os_str().is_empty())
            {
                next.dirs.insert(parent.to_owned());
            }
        }
        save(&mut plan, &mut register)?;
        next.binding = plan.binding.clone();
        Ok(Self { plan, next })
    }

    pub fn put(&mut self, name: &Path, mut input: impl Read) -> Result<()> {
        ensure!(self.plan.planned.remove(name), "Unexpected payload entry");
        let root = &self.plan.root;
        let dest = root.join(name);
        let parent = dest.parent().context("No parent")?;
        crate::recovery::clear_links(root, name)?;
        existing(root, name)?;
        fs::create_dir_all(parent)?;
        let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
        let mut hash = Sha256::new();
        let mut buf = vec![0; 128 * 1024];
        loop {
            let n = input.read(&mut buf)?;
            if n == 0 {
                break;
            }
            tmp.write_all(&buf[..n])?;
            hash.update(&buf[..n]);
        }
        tmp.flush()?;
        let digest = format!("{:x}", hash.finalize());
        let previous = crate::previous::Previous::take(&self.plan, name, &digest)?;
        let mut pending = Some(tmp);
        let result = crate::recovery::retry(
            || -> Result<()> {
                let file = pending.take().context("Missing temporary file")?;
                file.persist_noclobber(&dest).map(|_| ()).map_err(|e| {
                    pending = Some(e.file);
                    e.error.into()
                })
            },
            |ms| std::thread::sleep(std::time::Duration::from_millis(ms)),
        );
        if let Some(old) = previous {
            if result.is_err() {
                old.restore(&dest)?;
            } else {
                old.finish(&mut self.next)?;
            }
        }
        result?;
        self.next.files.insert(name.into(), digest);
        Ok(())
    }
    pub fn finish(mut self, mut register: impl FnMut(&str) -> Result<()>) -> Result<()> {
        ensure!(self.plan.planned.is_empty(), "Truncated setup");
        self.plan.retire(&mut self.next)?;
        save(&mut self.next, &mut register)?;
        register(self.next.binding.as_deref().context("Missing digest")?)?;
        crate::duplicates::clear(&self.next);
        Ok(())
    }
}
