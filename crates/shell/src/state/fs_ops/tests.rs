//! Directory entry and no-clobber regression tests.

/// Вставка папки в саму себя обязана падать ошибкой, а не рекурсией
/// до переполнения стека (краш 2026-07-31).
#[test]
fn paste_dir_into_itself_is_rejected() {
    let base = crate::test_temp::dir("kamin-paste");
    let dir = base.join("src-dir");
    std::fs::create_dir_all(dir.join("inner")).unwrap();
    std::fs::write(dir.join("a.txt"), "x").unwrap();

    let err = super::fs_paste(
        &dir.display().to_string(),
        &dir.display().to_string(),
        false,
    );
    assert!(err.is_err(), "копия в саму себя должна быть отклонена");
    let err = super::fs_paste(
        &dir.display().to_string(),
        &dir.join("inner").display().to_string(),
        false,
    );
    assert!(err.is_err(), "копия в потомка должна быть отклонена");

    // Обычная копия рядом работает.
    let copied = super::fs_paste(
        &dir.display().to_string(),
        &base.display().to_string(),
        false,
    );
    assert!(copied.unwrap().path.join("inner").is_dir());
    let _ = std::fs::remove_dir_all(&base);
}

/// Ни одна операция дерева не затирает файл, который уже стоит на этом имени.
#[test]
fn an_existing_file_survives_every_tree_operation() {
    let base = crate::test_temp::dir("kamin-fs-keep");
    let (from, to) = (base.join("from"), base.join("to"));
    for dir in [&from, &to] {
        std::fs::create_dir_all(dir).unwrap();
    }
    let write = |path: &std::path::Path, text: &str| std::fs::write(path, text).unwrap();
    let read = |path: &std::path::Path| std::fs::read_to_string(path).unwrap();
    write(&from.join("a.txt"), "new");
    write(&to.join("a.txt"), "old");
    let paste = |cut| {
        super::fs_paste(
            &from.join("a.txt").display().to_string(),
            &to.display().to_string(),
            cut,
        )
    };
    assert_eq!(paste(false).unwrap().path, to.join("a copy.txt"));
    assert_eq!(paste(false).unwrap().path, to.join("a copy 2.txt"));
    assert_eq!(read(&to.join("a copy 2.txt")), "new");
    assert!(paste(true).is_err());
    assert!(super::rename_new(&from.join("a.txt"), &to.join("a.txt")).is_err());
    assert!(super::create_new(&to.join("a.txt"), false).is_err());
    assert!(super::create_new(&to, true).is_err());
    assert_eq!(read(&to.join("a.txt")), "old");
    assert_eq!(read(&from.join("a.txt")), "new");

    super::rename_new(&from.join("a.txt"), &from.join("A.txt")).unwrap();
    super::create_new(&from.join("b.txt"), false).unwrap();
    std::fs::remove_file(to.join("a.txt")).unwrap();
    super::rename_new(&from.join("A.txt"), &to.join("a.txt")).unwrap();
    assert_eq!(read(&to.join("a.txt")), "new");
    std::fs::remove_dir_all(&base).unwrap();
}

#[test]
fn file_guard_two_entries_with_one_target_are_distinct() {
    let dir = crate::test_temp::dir("rename-occupied");
    std::fs::create_dir_all(&dir).unwrap();
    let target = dir.join("data.txt");
    let alias = dir.join("alias.txt");
    std::fs::write(&target, "kept").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink("data.txt", &alias).unwrap();
    #[cfg(windows)]
    if let Err(e) = std::os::windows::fs::symlink_file(&target, &alias) {
        assert_eq!(e.raw_os_error(), Some(1314));
        // Directory junctions can be made on systems where symlink creation is disabled.
        let directory = dir.join("folder");
        std::fs::create_dir(&directory).unwrap();
        let junction = dir.join("junction");
        let status = std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&directory)
            .status()
            .unwrap();
        assert!(status.success());
        assert!(!super::same_entry(&junction, &directory).unwrap());
        return;
    }
    assert!(!super::same_entry(&alias, &target).unwrap());
    assert_eq!(
        super::rename_new(&alias, &target).unwrap_err().kind(),
        std::io::ErrorKind::AlreadyExists
    );
    assert_eq!(std::fs::read(target).unwrap(), b"kept");
    assert!(alias.is_symlink());
}

#[cfg(windows)]
#[test]
fn review_guard_copy_preserves_named_streams_and_times() {
    use std::fs;
    let dir = crate::test_temp::dir("copy-streams");
    fs::create_dir_all(&dir).unwrap();
    let src = dir.join("sample.txt");
    let dst = dir.join("duplicate.txt");
    fs::write(&src, "original").unwrap();
    fs::write(
        dir.join("sample.txt:Zone.Identifier"),
        "[ZoneTransfer]\r\nZoneId=3\r\n",
    )
    .unwrap();
    let old = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
    fs::File::options()
        .write(true)
        .open(&src)
        .unwrap()
        .set_modified(old)
        .unwrap();
    super::copy_recursive(&src, &dst).unwrap();
    assert_eq!(
        fs::read(dir.join("duplicate.txt:Zone.Identifier")).unwrap(),
        b"[ZoneTransfer]\r\nZoneId=3\r\n"
    );
    assert_eq!(fs::metadata(dst).unwrap().modified().unwrap(), old);
}
