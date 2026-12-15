use super::*;
use std::fs;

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
