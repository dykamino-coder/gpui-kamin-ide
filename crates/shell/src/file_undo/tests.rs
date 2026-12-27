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
