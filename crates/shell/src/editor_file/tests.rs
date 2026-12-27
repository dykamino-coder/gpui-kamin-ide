use super::*;
use std::fs;
use std::io::{Seek, Write};

struct Scratch(std::path::PathBuf);

impl Scratch {
    fn new(name: &str, bytes: &[u8]) -> Self {
        let path = std::env::temp_dir().join(format!("kamin-editor-{}-{name}", std::process::id()));
        File::create_new(&path).unwrap().write_all(bytes).unwrap();
        Self(path)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

#[test]
fn same_size_changes_and_a_second_change_during_confirmation_are_preserved() {
    let path = &Scratch::new("change", b"first").0;
    let original = read(path).unwrap();
    let stamp = fs::metadata(path).unwrap().modified().unwrap();
    fs::write(path, b"other").unwrap();
    File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(stamp)
        .unwrap();
    let Save::Conflict(second) = save(path, "mine", original.base).unwrap() else {
        panic!()
    };
    assert_eq!(fs::read(path).unwrap(), b"other");
    fs::write(path, b"again").unwrap();
    let Save::Conflict(third) = save(path, "mine", second).unwrap() else {
        panic!()
    };
    assert_eq!(fs::read(path).unwrap(), b"again");
    let Save::Saved(saved) = save(path, "mine", third).unwrap() else {
        panic!()
    };
    assert_eq!(read(path).unwrap().base, Some(saved));
    assert_eq!(fs::read(path).unwrap(), b"mine");
    assert_eq!(
        save(path, "mine", original.base).unwrap(),
        Save::Saved(saved)
    );
    assert!(matches!(
        save(path, "🙂\r\n", Some(saved)),
        Ok(Save::Saved(_))
    ));
    assert_eq!(fs::read_to_string(path).unwrap(), "🙂\r\n");
}

#[test]
fn deletion_requires_confirmation_and_an_empty_replacement_is_a_new_version() {
    let path = &Scratch::new("missing", b"first").0;
    let base = read(path).unwrap().base;
    fs::remove_file(path).unwrap();
    assert_eq!(save(path, "mine", base).unwrap(), Save::Conflict(None));
    assert!(!path.exists());
    fs::write(path, b"").unwrap();
    assert!(matches!(
        save(path, "mine", None),
        Ok(Save::Conflict(Some(_)))
    ));
    assert_eq!(fs::read(path).unwrap(), b"");
    fs::remove_file(path).unwrap();
    assert!(matches!(save(path, "mine", None), Ok(Save::Saved(_))));
    assert_eq!(fs::read(path).unwrap(), b"mine");
}

#[test]
fn preview_is_bounded_and_never_offers_a_writable_baseline() {
    let path = &Scratch::new("preview", &vec![b'a'; LIMIT]).0;
    let base = read(path).unwrap().base;
    assert!(base.is_some());
    let mut file = File::options().write(true).open(path).unwrap();
    file.seek(io::SeekFrom::Start(LIMIT as u64 - 1)).unwrap();
    file.write_all("🙂".as_bytes()).unwrap();
    file.set_len(16 * 1024 * 1024).unwrap();
    drop(file);
    let preview = read(path).unwrap();
    assert!(preview.base.is_none());
    assert_eq!(preview.text, "a".repeat(LIMIT - 1) + "\n\n… (truncated)");
    assert!(save(path, "mine", base).is_err());
    assert_eq!(fs::metadata(path).unwrap().len(), 16 * 1024 * 1024);
    fs::write(path, [0xff]).unwrap();
    assert!(read(path).is_err());
}

thread_local! {static CRASH:std::cell::Cell<bool>=const{std::cell::Cell::new(false)};}
pub(super) fn interrupt_here() {
    if CRASH.get() {
        std::process::exit(77);
    }
}

#[test]
#[allow(
    clippy::disallowed_methods,
    reason = "Test-only crash fixture exchanges a temporary path with the child"
)]
fn file_guard_interruption_keeps_a_complete_revision() {
    const PATH: &str = "KAMIN_TEST_ATOMIC_SCRATCH";
    if let Some(p) = std::env::var_os(PATH) {
        let path = std::path::PathBuf::from(p);
        assert!(path.starts_with(std::env::temp_dir()));
        assert_eq!(path.file_name().unwrap(), "partial.txt");
        CRASH.set(true);
        save(&path, "XY", read(&path).unwrap().base).unwrap();
        panic!("missing injection point");
    }
    let dir = crate::test_temp::dir("save-interrupt");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("partial.txt");
    fs::write(&path, b"abcdef").unwrap();
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .arg("--exact")
        .arg("editor_file::tests::file_guard_interruption_keeps_a_complete_revision")
        .env(PATH, &path)
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(77));
    assert_eq!(fs::read(path).unwrap(), b"abcdef");
}

#[test]
fn file_guard_unprotected_linked_files_are_not_split_or_overwritten() {
    let path = &Scratch::new("links", b"before").0;
    let link = path.with_extension("hard");
    fs::hard_link(path, &link).unwrap();
    let result = save(path, "after", read(path).unwrap().base);
    let bytes = fs::read(&link).unwrap();
    fs::remove_file(link).unwrap();
    assert!(result.is_err());
    assert_eq!(bytes, b"before");
}

#[test]
fn file_guard_save_through_a_link_preserves_the_link_and_target_metadata() {
    let dir = crate::test_temp::dir("save-link");
    fs::create_dir_all(&dir).unwrap();
    let target = dir.join("file.txt");
    fs::write(&target, b"old").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&target, fs::Permissions::from_mode(0o640)).unwrap();
    }
    let link = dir.join("alias");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&target, &link).unwrap();
    #[cfg(windows)]
    if let Err(e) = std::os::windows::fs::symlink_file(&target, &link) {
        assert_eq!(e.raw_os_error(), Some(1314));
        let folder = dir.join("holder");
        fs::create_dir(&folder).unwrap();
        let resolved = folder.join("file.txt");
        fs::rename(&target, &resolved).unwrap();
        assert!(
            std::process::Command::new("cmd.exe")
                .args(["/D", "/C", "mklink", "/J"])
                .arg(&link)
                .arg(&folder)
                .status()
                .unwrap()
                .success()
        );
        let via = link.join("file.txt");
        assert!(matches!(
            save(&via, "new", read(&via).unwrap().base),
            Ok(Save::Saved(_))
        ));
        assert_eq!(fs::read(&resolved).unwrap(), b"new");
        assert_eq!(link.canonicalize().unwrap(), folder.canonicalize().unwrap());
        return;
    }
    assert!(matches!(
        save(&link, "new", read(&link).unwrap().base),
        Ok(Save::Saved(_))
    ));
    assert!(link.is_symlink());
    assert_eq!(fs::read(&target).unwrap(), b"new");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            target.metadata().unwrap().permissions().mode() & 0o777,
            0o640
        );
    }
}

#[test]
fn external_rename_and_identical_replacement_require_fresh_consent() {
    let dir = crate::test_temp::dir("external-rename");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("old.txt");
    let moved = dir.join("moved.txt");
    fs::write(&path, "disk").unwrap();
    let base = read(&path).unwrap().base;
    fs::rename(&path, &moved).unwrap();
    assert_eq!(save(&path, "draft", base).unwrap(), Save::Conflict(None));
    assert!(!path.exists());
    fs::write(&path, "disk").unwrap();
    let Save::Conflict(consent) = save(&path, "draft", base).unwrap() else {
        panic!("unrelated file overwritten")
    };
    assert_eq!(fs::read(&path).unwrap(), b"disk");
    let Save::Saved(next) = save(&path, "draft", consent).unwrap() else {
        panic!()
    };
    assert_eq!(read(&path).unwrap().base, Some(next));
    assert!(matches!(
        save(&path, "next", Some(next)),
        Ok(Save::Saved(_))
    ));
    assert_eq!(fs::read(&moved).unwrap(), b"disk");
}

#[test]
fn external_rename_legacy_draft_loads_but_does_not_authorize_replacement() {
    let path = &Scratch::new("old-revision", b"old").0;
    let mut old = serde_json::to_value(read(path).unwrap().base.unwrap()).unwrap();
    old.as_object_mut().unwrap().remove("identity");
    let legacy: Revision = serde_json::from_value(old).unwrap();
    assert!(matches!(
        save(path, "draft", Some(legacy)),
        Ok(Save::Conflict(Some(_)))
    ));
    assert_eq!(fs::read(path).unwrap(), b"old");
}
