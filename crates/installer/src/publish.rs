//! Намерение до первой замены, отпечатки за один проход, итоговый перечень.
use super::retired::{APP, LIST, Receipt, SETUP, existing, valid_name};
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};

pub struct Install {
    plan: Receipt,
    next: Receipt,
    replace: BTreeSet<PathBuf>,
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
        let root = &old.root;
        let mut plan = old.clone();
        plan.installing = true;
        plan.planned.clear();
        let mut next = Receipt {
            root: root.clone(),
            created_root: old.created_root,
            ..Default::default()
        };
        let mut replace = BTreeSet::new();
        for required in [APP, SETUP] {
            ensure!(
                names.iter().any(|p| p == Path::new(required)),
                "Incomplete setup"
            );
        }
        let aliases = old
            .files
            .keys()
            .map(|f| (crate::procs::path_key(f), f))
            .collect::<std::collections::BTreeMap<_, _>>();
        for name in names {
            valid_name(&name)?;
            ensure!(
                name != Path::new(LIST) && plan.planned.insert(name.clone()),
                "Invalid payload name"
            );
            for parent in name
                .ancestors()
                .skip(1)
                .filter(|p| !p.as_os_str().is_empty())
            {
                next.dirs.insert(parent.to_owned());
            }
            if let Ok(Some(dest)) = existing(root, &name)
                && (old.legacy
                    || old.files.contains_key(&name)
                    || aliases
                        .get(&crate::procs::path_key(&name))
                        .is_some_and(|old| {
                            root.join(old)
                                .canonicalize()
                                .ok()
                                .is_some_and(|path| Some(path) == dest.canonicalize().ok())
                        }))
            {
                replace.insert(name);
            }
        }
        save(&mut plan, &mut register)?;
        next.binding = plan.binding.clone();
        Ok(Self {
            plan,
            next,
            replace,
        })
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
        let mut replace = false;
        if let Some(current) = existing(root, name)? {
            if current.is_file() && self.replace.contains(name) {
                replace = true;
            } else {
                preserve(&current)?;
            }
        }
        let mut pending = Some(tmp);
        let result = crate::recovery::retry(
            || {
                let file = pending
                    .take()
                    .expect("temporary file available until published");
                let result = if replace {
                    file.persist(&dest)
                } else {
                    file.persist_noclobber(&dest)
                };
                result.map_err(|e| {
                    pending = Some(e.file);
                    e.error
                })
            },
            |ms| std::thread::sleep(std::time::Duration::from_millis(ms)),
        );
        if let Err(error) = result {
            if !replace {
                return Err(error.into());
            }
            existing(root, name)?;
            let tmp = pending.context("Missing temporary file")?;
            // Windows позволяет переименовать занятый образ даже при запрете замены.
            let backup = tempfile::Builder::new()
                .prefix(".kamin-old-")
                .tempfile_in(root)?
                .into_temp_path();
            fs::rename(&dest, &backup)?;
            let saved = backup.keep()?;
            if let Err(err) = tmp.persist_noclobber(&dest) {
                let _ = move_new(&saved, &dest);
                return Err(err.into());
            }
            if fs::remove_file(&saved).is_err() {
                self.next.files.insert(
                    saved.strip_prefix(root)?.into(),
                    super::retired::fingerprint(&saved)?,
                );
            }
        }
        // A packaged executable can be modified by DLP. Only completed packages
        // carry this policy. Backups and downloads always need their original bytes.
        if name
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("exe") || e.eq_ignore_ascii_case("dll"))
        {
            self.next.programs.insert(name.into());
        }
        self.next
            .files
            .insert(name.into(), format!("{:x}", hash.finalize()));
        Ok(())
    }
    pub fn finish(mut self, mut register: impl FnMut(&str) -> Result<()>) -> Result<()> {
        ensure!(self.plan.planned.is_empty(), "Truncated setup");
        self.plan.retire(&mut self.next);
        save(&mut self.next, &mut register)?;
        register(self.next.binding.as_deref().context("Missing digest")?)
    }
}

pub fn preserve(path: &Path) -> Result<()> {
    let name = path
        .file_name()
        .context("Missing file name")?
        .to_string_lossy();
    for i in 1..=1000 {
        let next = path.with_file_name(format!("{name}.before-KaminIDE-{i}"));
        if next.try_exists()? {
            continue;
        }
        move_new(path, &next)?;
        #[cfg(not(test))]
        crate::steps::klog(&format!("Preserved existing file as {}", next.display()));
        return Ok(());
    }
    anyhow::bail!("Cannot reserve backup name")
}
#[cfg(windows)]
fn move_new(from: &Path, to: &Path) -> Result<()> {
    use windows::{Win32::Storage::FileSystem::MoveFileW, core::HSTRING};
    // SAFETY: строки существуют до возврата MoveFileW, занятое имя не заменяется.
    unsafe {
        MoveFileW(&HSTRING::from(from), &HSTRING::from(to))?;
    }
    Ok(())
}
#[cfg(not(windows))]
fn move_new(from: &Path, to: &Path) -> Result<()> {
    fs::hard_link(from, to)?;
    fs::remove_file(from)?;
    Ok(())
}
