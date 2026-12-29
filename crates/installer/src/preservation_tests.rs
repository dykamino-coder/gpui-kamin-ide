//! A recorded path alone cannot authorize destruction of the file now there.
use super::*;

pub(super) fn saved(dir: &Path, name: &str) -> PathBuf {
    dir.join("replaced-files")
        .join(env!("CARGO_PKG_VERSION"))
        .join(name)
}

#[test]
fn preserve_replaced_dll_dropped_from_payload() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let name = "libEGL.dll";
    let old = install(&fresh(dir), &[name], false);
    fs::write(dir.join(name), "private build").unwrap();
    let current = install(&old, &[], false);
    assert!(!dir.join(name).exists());
    assert_eq!(fs::read(saved(dir, name)).unwrap(), b"private build");
    assert!(!current.files.contains_key(Path::new(name)));
}

#[test]
fn preserve_personal_version_marker_during_repair() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let name = "version.txt";
    let old = install(&fresh(dir), &[name], false);
    fs::write(dir.join(name), "personal").unwrap();
    let current = install(&old, &[name], false);
    assert_eq!(fs::read(dir.join(name)).unwrap(), b"installed");
    assert_eq!(fs::read(saved(dir, name)).unwrap(), b"personal");
    assert!(!current.files.contains_key(&saved(Path::new(""), name)));
}

#[test]
fn preserve_legacy_collision_with_new_snapshot() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let name = "snapshot_blob.bin";
    fs::write(dir.join(APP), "legacy").unwrap();
    fs::write(dir.join(name), "foreign").unwrap();
    let legacy = crate::location::migrate(dir, Some(dir), None);
    assert!(legacy);
    install(&fresh(dir), &[name], legacy);
    assert_eq!(fs::read(dir.join(name)).unwrap(), b"installed");
    assert_eq!(fs::read(saved(dir, name)).unwrap(), b"foreign");
}

#[test]
fn exact_repair_leaves_no_archive_or_retired_copies() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let old = install(&fresh(dir), &["version.txt"], false);
    let repaired = install(&old, &["version.txt"], false);
    assert_eq!(repaired.files, old.files);
    assert!(!dir.join("replaced-files").exists());
    assert_eq!(fs::read_dir(dir).unwrap().count(), 4);
}

#[test]
fn repeated_repairs_and_uninstall_keep_every_revision() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let name = "node/runtime.dll";
    let mut old = install(&fresh(dir), &[name], false);
    for body in ["first rewrite", "second rewrite"] {
        fs::write(dir.join(name), body).unwrap();
        old = install(&old, &[name], false);
    }
    fs::write(dir.join(name), "third rewrite").unwrap();
    old.retire(&mut Receipt::default()).unwrap();
    for (n, body) in [
        ("", "first rewrite"),
        ("-2", "second rewrite"),
        ("-3", "third rewrite"),
    ] {
        let archived = dir
            .join("replaced-files")
            .join(format!("{}{n}", env!("CARGO_PKG_VERSION")))
            .join(name);
        assert_eq!(fs::read_to_string(archived).unwrap(), body);
    }
    for n in 0..20 {
        fs::write(dir.join(format!("personal-{n}")), "private").unwrap();
    }
    let names = crate::preserve::remaining(dir, &dir.join(SETUP)).unwrap();
    assert_eq!(names[0], "replaced-files");
}

#[test]
fn existing_archive_name_is_not_destroyed() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let name = "version.txt";
    fs::write(dir.join("replaced-files"), "mine").unwrap();
    fs::write(dir.join(name), "custom").unwrap();
    install(&fresh(dir), &[name], false);
    assert_eq!(fs::read(dir.join("replaced-files")).unwrap(), b"mine");
    let archived = dir
        .join("replaced-files-2")
        .join(env!("CARGO_PKG_VERSION"))
        .join(name);
    assert_eq!(fs::read(archived).unwrap(), b"custom");
}

#[cfg(windows)]
#[test]
fn failure_to_move_reports_the_file_without_overwriting_it() {
    use std::os::windows::fs::OpenOptionsExt;
    let t = tempfile::tempdir().unwrap();
    let file = t.path().join("locked.txt");
    fs::write(&file, "mine").unwrap();
    let _lock = fs::File::options()
        .read(true)
        .share_mode(1)
        .open(&file)
        .unwrap();
    let err = crate::preserve::archive_once(t.path(), &file).unwrap_err();
    assert!(err.to_string().contains("locked.txt"));
    assert_eq!(fs::read(file).unwrap(), b"mine");
}
