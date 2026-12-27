//! A recorded path alone cannot authorize destruction of the file now there.
use super::*;

fn saved(dir: &Path, name: &str) -> PathBuf {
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
