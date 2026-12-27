//! Editor loading and checkpoint cost with a real input entity.
use super::*;
#[gpui::test]
fn review_session_batch_opens_selected_first(cx: &mut TestAppContext) {
    use crate::{events::EdEvent, host_link::ShellEvent, state::model::RootView};
    let cx = window(cx);
    let (tx, rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let dir = crate::test_temp::dir("session-batch");
    std::fs::create_dir_all(&dir).unwrap();
    let paths = ["a.rs", "b.rs"].map(|name| {
        let path = dir.join(name);
        std::fs::write(&path, name).unwrap();
        path.to_string_lossy().into_owned()
    });
    cx.update(|window, cx| {
        root.update(cx, |root, cx| {
            root.ed.editor_tabs_session = Some("A".into());
            for path in &paths {
                root.apply(ShellEvent::Ed(EdEvent::OpenFile(path.clone())), cx);
            }
            let mut replies = Vec::new();
            while replies.len() < 2 {
                let event = rx.recv_blocking().unwrap();
                if matches!(event, ShellEvent::Ed(EdEvent::FileOpened(..))) {
                    replies.push(event);
                }
            }
            for event in replies {
                root.apply(event, cx);
            }
            root.frame_editor_open(window, cx);
            assert_eq!(root.ed.editor_tabs.len(), 1);
            assert_eq!(root.ed.editor_tabs[0].path, paths[1]);
            root.frame_editor_open(window, cx);
            assert_eq!(root.ed.editor_active, 1);
            assert_eq!(root.ed.editor_tabs.len(), 2);
            assert_eq!(root.ed.editor_tabs[0].path, paths[0]);
        })
    });
}

#[gpui::test]
fn review_no_head_of_line_blocking(cx: &mut TestAppContext) {
    use crate::{editor_file::Document, state::model::RootView};
    let cx = window(cx);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let dir = crate::test_temp::dir("reply-order");
    let paths = ["a.rs", "b.rs"].map(|name| dir.join(name).display().to_string());
    cx.update(|window, cx| {
        root.update(cx, |root, cx| {
            root.ed.editor_tabs_session = Some("A".into());
            for path in &paths {
                root.open_owned(path.clone(), None);
            }
            root.ed.owners.complete(2, Ok(Document::default()));
            root.frame_editor_open(window, cx);
            assert_eq!(root.ed.editor_tabs.len(), 1);
            assert_eq!(root.ed.editor_tabs[0].path, paths[1]);
            assert_eq!(root.ed.owners.journal.books["A"].tabs[0].path, paths[0]);
            root.ed.owners.complete(1, Ok(Document::default()));
            root.frame_editor_open(window, cx);
            assert_eq!(root.ed.editor_tabs[0].path, paths[0]);
            assert_eq!(root.ed.editor_tabs[root.ed.editor_active].path, paths[1]);
        })
    });
}

#[gpui::test]
fn review_pending_edits_survive_lock_handoff(cx: &mut TestAppContext) {
    use crate::state::{editor_journal::Journal, model::RootView};
    let cx = window(cx);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let dir = crate::test_temp::dir("handoff");
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("draft.txt");
    std::fs::write(&file, "disk").unwrap();
    let mut editor = tab(file.to_str().unwrap(), "typed", cx);
    editor.base = crate::editor_file::read(&file).unwrap().base;
    editor.dirty = true;
    let path = dir.join("journal.json");
    std::fs::write(&path, "{}").unwrap();
    let mut disk = Journal::fixture(path.clone());
    cx.update(|_, cx| {
        root.update(cx, |root, cx| {
            root.ed.editor_tabs_session = Some("owner".into());
            root.ed.editor_tabs.push(editor);
            root.checkpoint(cx);
            disk.books = root.ed.owners.journal.books.clone();
            let sheet = std::sync::Arc::make_mut(disk.books.get_mut("owner").unwrap());
            sheet.tabs[0].draft.as_mut().unwrap().1.0 =
                gpui_component::input::Rope::from_str("older");
            root.resume_journal(disk, cx);
            assert!(root.ed.owners.journal.flush().recv_blocking().unwrap());
            let json = std::fs::read_to_string(path).unwrap();
            assert!(json.contains("older") && json.contains("typed"));
            assert_eq!(
                root.ed.owners.journal.books["owner"].tabs[0]
                    .draft
                    .as_ref()
                    .unwrap()
                    .1
                    .0
                    .to_string(),
                "typed"
            );
        })
    });
}
#[gpui::test]
#[ignore = "manual two MiB checkpoint measurement"]
fn review_two_mib_checkpoint(cx: &mut TestAppContext) {
    use crate::state::{editor_journal::Journal, model::RootView};
    let cx = window(cx);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let dir = crate::test_temp::dir("timed-journal");
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("draft.txt");
    std::fs::write(&file, "disk").unwrap();
    let draft = format!("{}\n", "x".repeat(511)).repeat(4096);
    let mut editor = tab(file.to_str().unwrap(), &draft, cx);
    editor.base = crate::editor_file::read(&file).unwrap().base;
    editor.dirty = true;
    let path = dir.join("journal.json");
    std::fs::write(&path, "{}").unwrap();
    cx.update(|_, cx| {
        root.update(cx, |root, cx| {
            root.ed.editor_tabs_session = Some("owner".into());
            root.ed.editor_tabs.push(editor);
            root.ed.owners.journal = Journal::fixture(path.clone());
            let mut capture = vec![];
            let mut publish = vec![];
            for _ in 0..9 {
                let begin = std::time::Instant::now();
                root.checkpoint(cx);
                capture.push(begin.elapsed());
                let journal = &root.ed.owners.journal;
                assert!(journal.flush().recv_blocking().unwrap());
                publish.push(journal.last_write());
            }
            capture.sort();
            publish.sort();
            eprintln!("2 MiB snapshot {capture:?}, publish {publish:?}");
            assert!(std::fs::metadata(path).unwrap().len() > 2097152);
        })
    });
}
