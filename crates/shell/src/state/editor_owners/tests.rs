//! Request ownership, migration and duplicate suppression.
use super::*;
#[test]
fn reversed_replies_stay_in_owner_order() {
    let mut owners = Owners::default();
    for (i, id) in ["a", "b", "a"].iter().enumerate() {
        owners.pending.push(Open {
            owner: id.to_string(),
            ticket: i as u64,
            read_id: i as u64,
            entry: Entry::default(),
            target: Some((i as u32, 1)),
            reply: None,
            restore: false,
            select: true,
        });
    }
    owners.complete(2, Ok(Document::default()));
    assert_eq!(owners.take("a").unwrap().target, Some((2, 1)));
    owners.complete(1, Err("fixture".into()));
    assert_eq!(owners.take("b").unwrap().ticket, 1);
    owners.complete(0, Ok(Document::default()));
    assert_eq!(owners.take("a").unwrap().ticket, 0);
    assert!(owners.take("a").is_none());
}

#[gpui::test]
fn boot_request_never_masks_a_recovered_draft(cx: &mut gpui::TestAppContext) {
    use gpui::AppContext as _;
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    let dir = crate::test_temp::dir("editor-boot");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("note");
    std::fs::write(&path, "disk").unwrap();
    let base = crate::editor_file::read(&path).unwrap().base.unwrap();
    let path = path.display().to_string();
    root.update(cx, |root, _| {
        root.open_owned(path.clone(), Some((3, 7)));
        root.ed.owners.journal.books.insert(
            "a".into(),
            Arc::new(Sheet {
                active: None,
                tabs: vec![Entry {
                    path: path.clone(),
                    pinned: true,
                    draft: Some((
                        base,
                        DraftText(gpui_component::input::Rope::from_str("draft")),
                    )),
                }],
            }),
        );
        root.ed.editor_tabs_session = Some("a".into());
        root.restore_owned("a");
        let request = root.ed.owners.take("a").unwrap();
        assert_eq!(request.target, Some((3, 7)));
        assert!(request.entry.pinned);
        assert_eq!(request.reply.unwrap().unwrap().text, "draft");
        assert!(root.ed.owners.pending.is_empty());
    });
}

#[gpui::test]
fn import_legacy_paths_only_into_first_owner(cx: &mut gpui::TestAppContext) {
    use gpui::AppContext as _;
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    let dir = crate::test_temp::dir("editor-import");
    root.update(cx, |root, _| {
        root.ed.owners.journal.legacy = ["first", "second"]
            .map(|s| dir.join(s).display().to_string())
            .into();
        root.restore_owned("a");
        root.restore_owned("b");
        root.restore_owned("a");
        let pending = &root.ed.owners.pending;
        assert_eq!(pending.len(), 2);
        assert!(pending.iter().all(|r| r.owner == "a"));
        assert!(pending[0].entry.path.ends_with("first"));
        assert!(pending[1].select);
    });
}

#[test]
fn review_checkpoint_delay_tracks_cost() {
    use std::time::Duration;
    for (cost, expected) in [(0, 250), (25, 250), (100, 1000), (600, 5000)] {
        assert_eq!(
            checkpoint_delay(Duration::from_millis(cost)),
            Duration::from_millis(expected)
        );
    }
}
