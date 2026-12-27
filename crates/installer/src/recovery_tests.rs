//! Переход с 1.1.7, повреждения и отказы на подставных деревьях.
use super::*;
use crate::{procs, recovery};
#[test]
fn legacy_repair_interruption_retry_and_uninstall() {
    for damaged in [false, true] {
        let t = tempfile::tempdir().unwrap();
        let dir = t.path();
        for rel in [
            APP,
            SETUP,
            "stranger.dll",
            "notes.txt",
            "KaminIDE_1.1.7_x64-setup.exe",
            ".kamin-old-123-4",
            "KaminIDE_mine_x64-setup.exe",
        ] {
            fs::write(dir.join(rel), "old").unwrap();
        }
        fs::create_dir(dir.join("runtime")).unwrap();
        fs::write(dir.join("runtime/kaminhost.exe"), "host").unwrap();
        if damaged {
            fs::write(dir.join(LIST), "corrupt").unwrap();
        }
        let hash = damaged.then_some("invalid");
        let migrate = crate::location::migrate;
        assert!(!migrate(dir, None, None));
        assert!(!migrate(dir, Some(dir), Some("invalid")));
        let legacy = migrate(dir, Some(dir), hash);
        assert_eq!(legacy, !damaged);
        let mut old = recovery::inventory(dir, hash, true).unwrap();
        old.legacy = legacy;
        assert!(old.binding.is_none());
        assert_eq!(
            procs::owns_image(&old, &dir.join("runtime/kaminhost.exe")),
            legacy
        );
        let mut binding = String::new();
        let mut i = Install::begin(
            &old,
            vec![APP.into(), SETUP.into(), "runtime/kaminhost.exe".into()],
            |s| {
                binding = s.into();
                Ok(())
            },
        )
        .unwrap();
        i.put(APP.as_ref(), &b"partial"[..]).unwrap();
        drop(i);
        let intent = recovery::inventory(dir, Some(&binding), true).unwrap();
        assert!(intent.installing);
        let done = install(&intent, &["runtime/kaminhost.exe"], false);
        let backup = dir
            .join("replaced-files")
            .join(format!("{}-2", env!("CARGO_PKG_VERSION")))
            .join(APP);
        assert_eq!(fs::read(saved(dir, APP)).unwrap(), b"old");
        assert_eq!(fs::read(backup).unwrap(), b"partial");
        assert_eq!(
            fs::read(dir.join("KaminIDE_1.1.7_x64-setup.exe")).unwrap(),
            b"old"
        );
        assert_eq!(fs::read(dir.join(".kamin-old-123-4")).unwrap(), b"old");
        done.retire(&mut Receipt::default()).unwrap();
        assert_eq!(
            fs::read(saved(dir, "runtime/kaminhost.exe")).unwrap(),
            b"host"
        );
        for rel in ["stranger.dll", "notes.txt", "KaminIDE_mine_x64-setup.exe"] {
            assert_eq!(fs::read(dir.join(rel)).unwrap(), b"old");
        }
    }
}
#[test]
fn lost_receipt_does_not_adopt_known_images() {
    let t = tempfile::tempdir().unwrap();
    let dir = t.path();
    for name in [APP, SETUP, "libcef.dll", "own.dll", LIST] {
        fs::write(dir.join(name), "test").unwrap();
    }
    recovery::inventory(dir, Some("bad"), false)
        .unwrap()
        .retire(&mut Receipt::default())
        .unwrap();
    for name in [APP, SETUP, "libcef.dll", "own.dll", LIST] {
        assert!(dir.join(name).exists());
    }
}
#[test]
fn image_identity_uses_canonical_prefix() {
    let t = tempfile::tempdir().unwrap();
    let dir = t.path();
    let old = install(&fresh(dir), &[], false);
    let image = dir.join(APP);
    let canonical = image.canonicalize().unwrap();
    assert_eq!(canonical.strip_prefix(&old.root).unwrap(), Path::new(APP));
    assert!(procs::owns_image(&old, &image));
    assert!(procs::owns_image(&old, &canonical));
}
#[test]
fn retry_budget_and_wait_order() {
    let mut ms = 0;
    let mut tries = 0;
    let t = tempfile::tempdir().unwrap();
    let file = t.path().join(APP);
    recovery::retry(
        || {
            tries += 1;
            if tries < 4 {
                return Err(());
            }
            fs::write(&file, "ok").map_err(|_| ())
        },
        |n| ms += n,
    )
    .unwrap();
    assert_eq!(tries, 4);
    assert!(ms <= 10_000);
    let mut old = fresh(t.path());
    old.files.insert(APP.into(), String::new());
    crate::uninstall::retire_after_wait(&old, || {
        assert!(file.exists());
        fs::remove_file(&file).unwrap();
    })
    .unwrap();
    assert!(!file.exists());
}

#[test]
fn backup_needs_a_record_and_the_original_bytes() {
    let t = tempfile::tempdir().unwrap();
    let mut receipt = fresh(t.path());
    for name in [".kamin-old-ABC123", ".kamin-old-ABC124"] {
        let path = t.path().join(name);
        fs::write(&path, "owned").unwrap();
        receipt
            .files
            .insert(name.into(), fingerprint(&path).unwrap());
    }
    let changed = t.path().join(".kamin-old-ABC124");
    fs::write(&changed, "mine").unwrap();
    receipt.retire(&mut Receipt::default()).unwrap();
    assert!(!t.path().join(".kamin-old-ABC123").exists());
    assert_eq!(
        fs::read(saved(t.path(), ".kamin-old-ABC124")).unwrap(),
        b"mine"
    );
}
