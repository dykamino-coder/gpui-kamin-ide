use super::*;
use crate::state::{editor_journal::Journal, model::RootView};

#[gpui::test]
fn review_guard_save_preserves_both_hard_links(cx: &mut TestAppContext) {
    let cx = window(cx);
    let dir = crate::test_temp::dir("fallback");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("target");
    let alias = dir.join("link");
    std::fs::write(&path, "first").unwrap();
    std::fs::hard_link(&path, &alias).unwrap();
    let mut editor = tab(path.to_str().unwrap(), "second", cx);
    editor.dirty = true;
    editor.base = crate::editor_file::read(&path).unwrap().base;
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    cx.update(|_, cx| {
        root.update(cx, |r, cx| {
            r.ed.owners.journal = Journal::fixture(dir.join("journal.json"));
            r.ed.editor_tabs_session = Some("a".into());
            r.ed.editor_tabs = vec![editor];
            r.save_editor(cx);
        })
    });
    let until = std::time::Instant::now() + std::time::Duration::from_secs(3);
    while std::time::Instant::now() < until {
        cx.executor()
            .advance_clock(std::time::Duration::from_millis(100));
        cx.run_until_parked();
        if cx.update(|_, cx| !root.read(cx).ed.editor_tabs[0].dirty) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    assert_eq!(std::fs::read(&alias).unwrap(), b"second");
    assert_eq!(std::fs::read(&path).unwrap(), b"second");
}

#[test]
fn review_guard_receipt_requires_exact_durable_revision() {
    use crate::state::editor_journal::{DraftText, Entry, Sheet};
    let dir = crate::test_temp::dir("save-receipt");
    std::fs::create_dir_all(&dir).unwrap();
    let journal = dir.join("journal.json");
    let file = dir.join("test.txt");
    std::fs::write(&file, "abcdef").unwrap();
    let base = crate::editor_file::read(&file).unwrap().base.unwrap();
    let mut writer = Journal::fixture(journal.clone());
    let path = file.display().to_string();
    let entry = Entry {
        path: path.clone(),
        pinned: false,
        draft: Some((base, DraftText(gpui_component::input::Rope::from_str("XY")))),
    };
    writer.books.insert(
        "a".into(),
        std::sync::Arc::new(Sheet {
            tabs: vec![entry],
            active: Some(path.clone()),
        }),
    );
    writer.write();
    assert!(writer.draft_receipt("b", &path, "XY").is_none());
    assert!(writer.draft_receipt("a", &path, "newer").is_none());
    assert!(
        writer
            .draft_receipt("a", &path, "XY")
            .unwrap()
            .recv_blocking()
            .unwrap()
    );
    // Reproduce the on-disk state at the crash between write_all and set_len.
    std::fs::write(&file, "XYcdef").unwrap();
    drop(writer);
    let reopened = Journal::fixture(journal);
    let (_, text) = reopened.books["a"].tabs[0].draft.as_ref().unwrap();
    assert_eq!(text.0.to_string(), "XY");
    assert_eq!(std::fs::read(&file).unwrap(), b"XYcdef");
}

#[cfg(windows)]
#[test]
fn review_guard_handle_denies_rename_but_allows_a_verified_overwrite() {
    use crate::editor_file::{Save, read, retryable, save, save_recovered};
    use std::os::windows::fs::OpenOptionsExt;
    let dir = crate::test_temp::dir("deny-delete");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("held.txt");
    std::fs::write(&path, "before").unwrap();
    let base = read(&path).unwrap().base;
    let guard = std::fs::File::options()
        .read(true)
        .share_mode(3)
        .open(&path)
        .unwrap();
    assert!(retryable(&save(&path, "after", base).unwrap_err()));
    assert_eq!(std::fs::read(&path).unwrap(), b"before");
    assert!(matches!(
        save_recovered(&path, "after", base).unwrap(),
        Save::Saved(_)
    ));
    assert_eq!(std::fs::read(&path).unwrap(), b"after");
    drop(guard);
}
