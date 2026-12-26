//! Journal persistence against disposable files.
use super::*;
#[test]
fn crash_restore_keeps_order_baselines_and_both_owners() {
    let dir = crate::test_temp::dir("editor-journal");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("editors-v1.json");
    let file = dir.join("note");
    fs::write(&file, "original").unwrap();
    let base = crate::editor_file::read(&file).unwrap().base.unwrap();
    let books: Books = ["A", "B"]
        .map(|id| {
            (
                id.into(),
                Arc::new(Sheet {
                    tabs: vec![
                        Entry {
                            path: "first".into(),
                            pinned: true,
                            draft: None,
                        },
                        Entry {
                            path: file.display().to_string(),
                            pinned: false,
                            draft: Some((
                                base,
                                DraftText(gpui_component::input::Rope::from_str(id)),
                            )),
                        },
                    ],
                    active: Some("first".into()),
                }),
            )
        })
        .into();
    publish(&path, &books, LIMIT).unwrap();
    fs::write(&file, "external").unwrap();
    assert!(publish(&path, &Books::new(), 1).is_err());
    assert_eq!(read(&path).unwrap().unwrap(), books);
    assert_eq!(fs::read(&file).unwrap(), b"external");
    fs::write(&path, "{").unwrap();
    assert!(read(&path).is_err());
}

#[test]
fn confirmed_cleanup_removes_bytes_even_when_another_draft_exceeds_capacity() {
    let path = crate::test_temp::dir("journal-retire").join("drafts.json");
    let _lock = acquire(&path).unwrap();
    let file = path.with_extension("txt");
    fs::write(&file, "base").unwrap();
    let base = crate::editor_file::read(&file).unwrap().base.unwrap();
    let tab = |name: &str| Entry {
        path: name.into(),
        pinned: false,
        draft: Some((
            base,
            DraftText(gpui_component::input::Rope::from_str(&format!(
                "text-{name}"
            ))),
        )),
    };
    let mut books: Books = [(
        "a".into(),
        Arc::new(Sheet {
            tabs: vec![tab("retired"), tab("retained")],
            active: None,
        }),
    )]
    .into();
    publish(&path, &books, LIMIT).unwrap();
    Arc::make_mut(books.get_mut("a").unwrap()).tabs.remove(0);
    retire(&path, &books).unwrap();
    let stored = fs::read_to_string(&path).unwrap();
    assert!(!stored.contains("retired"));
    assert!(stored.contains("text-retained"));
    Arc::make_mut(books.get_mut("a").unwrap()).tabs[0].draft = None;
    retire(&path, &books).unwrap();
    let stored = fs::read_to_string(&path).unwrap();
    assert!(stored.contains("retained"));
    assert!(!stored.contains("text-retained"));
}

#[test]
fn review_clean_exit_without_recovery() {
    let journal = Journal {
        failed: true,
        ..Default::default()
    };
    assert!(journal.flush().recv_blocking().unwrap());
}
#[test]
fn review_broken_journals_are_preserved_separately() {
    let dir = crate::test_temp::dir("journal-broken");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("drafts.json");
    for bytes in ["{", "[broken"] {
        fs::write(&path, bytes).unwrap();
        let error = read(&path).unwrap_err();
        assert!(!path.exists());
        assert!(fs::read_dir(&dir).unwrap().flatten().any(|e| {
            error.to_string().contains(&e.path().display().to_string())
                && fs::read(e.path()).unwrap() == bytes.as_bytes()
        }));
    }
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
}
#[test]
fn review_lock_is_retried() {
    let path = crate::test_temp::dir("journal-lock").join("drafts.json");
    let lock = acquire(&path).unwrap();
    let unlock = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(120));
        drop(lock);
    });
    let result = acquire(&path);
    unlock.join().unwrap();
    assert!(result.is_ok(), "{result:?}");
}

#[test]
fn review_quarantine_restarts_worker_and_reports_location() {
    let dir = crate::test_temp::dir("broken-restart");
    let path = dir.join("journal.json");
    let lock = acquire(&path);
    fs::write(&path, "{").unwrap();
    let (tx, rx) = smol::channel::unbounded();
    let journal = Journal::connect(tx, path.clone(), lock);
    let ShellEvent::Toast(toast) = rx.recv_blocking().unwrap() else {
        panic!("missing toast")
    };
    assert!(
        toast
            .message
            .contains(&path.with_extension("damaged-1.json").display().to_string())
    );
    journal.write();
    assert!(journal.flush().recv_blocking().unwrap());
    assert_eq!(read(&path).unwrap(), Some(Books::new()));
}
#[test]
fn review_failed_writer_cannot_confirm_dirty_text() {
    let dir = crate::test_temp::dir("dirty-flush");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("file");
    fs::write(&path, "base").unwrap();
    let base = crate::editor_file::read(&path).unwrap().base.unwrap();
    let mut journal = Journal {
        failed: true,
        ..Default::default()
    };
    let mut sheet = Sheet::default();
    sheet.tabs.push(Entry {
        draft: Some((
            base,
            DraftText(gpui_component::input::Rope::from_str("new")),
        )),
        ..Default::default()
    });
    journal.books.insert("owner".into(), Arc::new(sheet));
    assert!(!journal.flush().recv_blocking().unwrap());
}
