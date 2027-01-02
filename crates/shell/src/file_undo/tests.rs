use super::*;

#[test]
fn file_guard_undo_rejects_a_replaced_directory_and_later_content() {
    let dir = crate::test_temp::dir("undo-replacement");
    let path = dir.join("item");
    fs::create_dir_all(&path).unwrap();
    let record =
        || Record::capture("a".into(), FsUndo::Create(path.display().to_string())).unwrap();
    let first = record();
    fs::rename(&path, dir.join("original")).unwrap();
    fs::create_dir(&path).unwrap();
    assert!(first.checked().is_err());
    let second = record();
    assert!(second.clone().checked().is_ok());
    fs::write(path.join("keep"), "work").unwrap();
    assert!(second.checked().is_err());
    assert_eq!(fs::read(path.join("keep")).unwrap(), b"work");
}

#[test]
fn file_guard_pin_does_not_block_the_first_save() {
    let dir = crate::test_temp::dir("created-then-saved");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("new.txt");
    let (tx, rx) = smol::channel::unbounded();
    created(
        &tx,
        Some("project"),
        1,
        &path,
        File::create_new(&path).unwrap(),
    );
    let ShellEvent::Ed(EdEvent::PushFsUndo(record)) = rx.try_recv().unwrap() else {
        panic!()
    };
    let base = crate::editor_file::read(&path).unwrap().base;
    assert!(matches!(
        crate::editor_file::save(&path, "written", base),
        Ok(crate::editor_file::Save::Saved(_))
    ));
    assert!(record.checked().is_err());
    assert_eq!(fs::read(path).unwrap(), b"written");
}

thread_local! {pub(super) static READ:std::cell::Cell<u64>=const{std::cell::Cell::new(0)};}

#[test]
fn review_guard_history_does_not_lock_ancestors() {
    let dir = crate::test_temp::dir("undo-parent");
    let parent = dir.join("parent");
    let path = parent.join("sub").join("f.txt");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let (tx, rx) = smol::channel::unbounded();
    created(&tx, Some("a"), 1, &path, File::create_new(&path).unwrap());
    let record = rx.try_recv().unwrap();
    fs::rename(&parent, dir.join("renamed")).unwrap();
    drop(record);
}

#[test]
fn review_guard_paste_checks_metadata_only() {
    let dir = crate::test_temp::dir("paste-sparse");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("sparse");
    File::create_new(&path)
        .unwrap()
        .set_len(64 * 1024 * 1024)
        .unwrap();
    READ.set(0);
    let mut sample = Counted(open(&path).unwrap());
    std::io::Read::read_exact(&mut sample, &mut [0u8; 8]).unwrap();
    assert_eq!(READ.get(), 8);
    drop(sample);
    READ.set(0);
    let record = Record::capture(
        "a".into(),
        FsUndo::Paste {
            dst: dir.display().to_string(),
            cut_src: None,
        },
    )
    .unwrap();
    assert!(record.clone().checked().is_ok());
    assert_eq!(READ.get(), 0);
    fs::write(&path, b"later").unwrap();
    assert!(record.checked().is_err());
}

// Instrument the handles used in revision(), including reads from a future
// accidental io::copy. Metadata queries are deliberately not counted.
pub(super) struct Counted(pub(super) File);
impl std::ops::Deref for Counted {
    type Target = File;
    fn deref(&self) -> &File {
        &self.0
    }
}
impl std::io::Read for Counted {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = std::io::Read::read(&mut self.0, buf)?;
        READ.set(READ.get() + n as u64);
        Ok(n)
    }
}
