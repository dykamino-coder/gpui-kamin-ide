//! Подставная установка с имитацией реестра. Никаких системных изменений.
use super::*;
use crate::{
    location::{choose, same_copy},
    publish::Install,
};
use preservation_tests::saved;

fn fresh(dir: &Path) -> Receipt {
    Receipt {
        root: dir.canonicalize().unwrap(),
        ..Default::default()
    }
}
fn install(old: &Receipt, extra: &[&str], legacy: bool) -> Receipt {
    let names: Vec<PathBuf> = [APP, SETUP]
        .into_iter()
        .chain(extra.iter().copied())
        .map(PathBuf::from)
        .collect();
    let mut binding = String::new();
    let mut register = |s: &str| {
        binding = s.to_owned();
        Ok(())
    };
    let mut installing = Install::begin(
        &Receipt {
            legacy,
            ..old.clone()
        },
        names.clone(),
        &mut register,
    )
    .unwrap();
    for name in names {
        installing.put(&name, &b"installed"[..]).unwrap();
    }
    installing.finish(register).unwrap();
    Receipt::load(&old.root, &binding).unwrap()
}
#[test]
fn an_update_removes_what_the_new_version_no_longer_ships() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let old = install(
        &fresh(dir),
        &["runtime/old.dll", "other/user.txt", "empty/gone"],
        false,
    );
    for rel in [
        "notes.txt",
        "runtime/notes.txt",
        "notes.kamin-old-mine",
        "other/user.txt",
        APP,
        "runtime/new.dll",
        "runtime/old.dll",
    ] {
        fs::write(dir.join(rel), "mine").unwrap();
    }
    let list = install(&old, &["runtime/new.dll"], false);
    assert!(!dir.join("runtime/old.dll").exists());
    assert!(!dir.join("empty").exists());
    assert!(!list.installing);
    assert_eq!(fs::read(dir.join(APP)).unwrap(), b"installed");
    fs::write(dir.join(APP), "modified").unwrap();
    fs::write(dir.join("runtime/old.dll"), "installed").unwrap();
    list.retire(&mut Receipt::default()).unwrap();
    assert!(dir.join("runtime/old.dll").exists());
    assert!(!dir.join(APP).exists());
    assert!(!dir.join("runtime/new.dll").exists());
    for rel in ["other/user.txt", "runtime/new.dll", "runtime/old.dll", APP] {
        assert_eq!(fs::read(saved(dir, rel)).unwrap(), b"mine");
    }
    for rel in ["notes.txt", "runtime/notes.txt", "notes.kamin-old-mine"] {
        assert_eq!(fs::read(dir.join(rel)).unwrap(), b"mine");
    }
}

#[test]
fn interrupted_update_preserves_unconfirmed_files() {
    let t = tempfile::tempdir().unwrap();
    let mut binding = String::new();
    let mut i = Install::begin(&fresh(t.path()), vec![APP.into(), SETUP.into()], |s| {
        binding = s.to_owned();
        Ok(())
    })
    .unwrap();
    i.put(APP.as_ref(), &b"partial"[..]).unwrap();
    let intent = Receipt::load(t.path(), &binding).unwrap();
    assert!(intent.installing);
    let done = install(&intent, &[], false);
    assert!(!done.installing);
    assert_eq!(fs::read(saved(t.path(), APP)).unwrap(), b"partial");
}

#[test]
fn location_distinguishes_first_install_and_registered_legacy() {
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    let dir = a.path();
    assert!(validate_root(dir.ancestors().last().unwrap()).is_err());
    assert!(same_copy(dir, &b.path().join(SETUP)).is_err());
    assert!(valid_name(Path::new("../outside")).is_err());
    fs::write(dir.join("notes.txt"), "old").unwrap();
    assert_eq!(choose(dir.into(), false).unwrap(), dir.join("KaminIDE"));
    for rel in [APP, "notes.txt"] {
        fs::write(dir.join(rel), "old").unwrap();
    }
    assert_eq!(choose(dir.into(), false).unwrap(), dir.join("KaminIDE"));
    assert_eq!(choose(dir.into(), true).unwrap(), dir);
    install(&fresh(dir), &[], true);
    assert_eq!(fs::read(dir.join(APP)).unwrap(), b"installed");
    assert_eq!(fs::read(dir.join("notes.txt")).unwrap(), b"old");
}
#[test]
fn powershell_digest_recognizes_previous_payload() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let old = install(&fresh(dir), &[], false);
    let digest = old.binding.unwrap().to_ascii_uppercase();
    let current = crate::recovery::inventory(dir, Some(&digest), true).unwrap();
    assert!(!current.legacy);
    fs::write(dir.join("version.txt"), "mine").unwrap();
    install(&current, &["version.txt"], current.legacy);
    assert_eq!(fs::read(saved(dir, "version.txt")).unwrap(), b"mine");
}

#[test]
fn changed_inventory_never_grants_ownership() {
    let temp = tempfile::tempdir().unwrap();
    fs::write(temp.path().join(LIST), "{}").unwrap();
    assert!(Receipt::load(temp.path(), "other").is_err());
}
#[cfg(windows)]
#[test]
fn junction_never_grants_ownership() {
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    let link = a.path().join("runtime");
    let status = crate::bounded::status(
        std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/J"])
            .arg(&link)
            .arg(b.path()),
    )
    .unwrap();
    assert!(status.success());
    let app = link.join("app");
    fs::create_dir_all(&app).unwrap();
    validate_root(&app).unwrap();
    same_copy(&app, &b.path().join("app").join(SETUP)).unwrap();
    let foreign = b.path().join("x.kamin-old-mine");
    fs::write(&foreign, "mine").unwrap();
    let mut old = Receipt {
        root: a.path().canonicalize().unwrap(),
        ..Default::default()
    };
    old.files.insert(
        "runtime/x.kamin-old-mine".into(),
        fingerprint(&foreign).unwrap(),
    );
    old.retire(&mut Receipt::default()).unwrap();
    assert!(foreign.exists());
    install(&old, &["runtime/foo"], false);
    assert!(foreign.exists());
    assert!(link.join("foo").exists());
    assert!(!b.path().join("foo").exists());
    fs::remove_dir(saved(a.path(), "runtime")).unwrap();
}

#[path = "duplicate_tests.rs"]
mod duplicate_tests;
#[path = "preservation_tests.rs"]
mod preservation_tests;

#[path = "recovery_tests.rs"]
mod recovery_tests;

#[path = "timing_tests.rs"]
mod timing_tests;

#[test]
fn intent_does_not_adopt_an_unpublished_name() {
    let t = tempfile::tempdir().unwrap();
    let path = t.path().join("snapshot_blob.bin");
    let mut binding = String::new();
    let plan = Install::begin(
        &fresh(t.path()),
        vec![APP.into(), SETUP.into(), "snapshot_blob.bin".into()],
        |digest| {
            binding = digest.to_owned();
            Ok(())
        },
    )
    .unwrap();
    drop(plan);
    fs::write(&path, "mine").unwrap();
    let intent = Receipt::load(t.path(), &binding).unwrap();
    let done = install(&intent, &[], false);
    done.retire(&mut Receipt::default()).unwrap();
    assert_eq!(fs::read(path).unwrap(), b"mine");
}

#[test]
fn no_sweeping_of_unrecorded_backups() {
    let t = tempfile::tempdir().unwrap();
    let old = install(&fresh(t.path()), &[], false);
    let path = t.path().join(".kamin-old-ABC123");
    fs::write(&path, "mine").unwrap();
    let list = crate::recovery::inventory(t.path(), old.binding.as_deref(), false).unwrap();
    list.retire(&mut Receipt::default()).unwrap();
    assert_eq!(fs::read(path).unwrap(), b"mine");
}

#[test]
fn damaged_inventory_gives_no_authority_over_existing_names() {
    let t = tempfile::tempdir().unwrap();
    fs::write(t.path().join(LIST), "invalid").unwrap();
    fs::write(t.path().join("version.txt"), "mine").unwrap();
    let old = crate::recovery::inventory(t.path(), Some("bad"), true).unwrap();
    install(&old, &["version.txt"], old.legacy);
    assert_eq!(fs::read(saved(t.path(), "version.txt")).unwrap(), b"mine");
}
