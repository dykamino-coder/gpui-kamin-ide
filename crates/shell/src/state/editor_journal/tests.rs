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
