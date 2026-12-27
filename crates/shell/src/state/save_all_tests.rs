//! Keep unsafe documents dirty while saving unrelated buffers.
use super::*;

#[gpui::test]
fn extension_documents_all_still_saves_loaded_files_with_unopened_drafts(cx: &mut TestAppContext) {
    use crate::state::editor_journal::{DraftText, Entry, Sheet};
    let cx = window(cx);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let active = fixture("active", cx);
    let unopened = fixture("draft", cx);
    let a = active.path.clone();
    let b = unopened.path.clone();
    root.update(cx, |view, cx| {
        view.ed.editor_tabs = vec![active];
        let tab = Entry {
            path: b.clone(),
            pinned: false,
            draft: Some((
                unopened.base.unwrap(),
                DraftText(unopened.input.read(cx).text().clone()),
            )),
        };
        view.ed.owners.journal.books.insert(
            "unopened".into(),
            Sheet {
                tabs: vec![tab],
                active: None,
            }
            .into(),
        );
    });
    assert!(!perform(&root, cx, Action::SaveAll));
    assert_eq!(std::fs::read(&a).unwrap(), b"active");
    assert_eq!(std::fs::read(&b).unwrap(), b"original");
    root.read_with(cx, |view, _| {
        assert!(!view.ed.editor_tabs[0].dirty);
        assert!(
            view.ed.owners.journal.books["unopened"].tabs[0]
                .draft
                .is_some()
        );
    });
}

#[gpui::test]
fn extension_documents_all_skips_both_aliases_and_an_ineligible_buffer(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let first = fixture("first", cx);
    let a = first.path.clone();
    let mut other = tab(&a, "other", cx);
    other.base = first.base;
    other.dirty = true;
    let mut preview = fixture("preview", cx);
    preview.base = None;
    let last = fixture("last", cx);
    let b = last.path.clone();
    root.update(cx, |view, _| {
        view.ed.editor_tabs = vec![first, other, preview, last]
    });
    assert!(!perform(&root, cx, Action::SaveAll));
    assert_eq!(std::fs::read(&a).unwrap(), b"original");
    assert_eq!(std::fs::read(&b).unwrap(), b"last");
    root.read_with(cx, |view, _| {
        assert!(view.ed.editor_tabs[..3].iter().all(|t| t.dirty));
        assert!(!view.ed.editor_tabs[3].dirty);
    });
}
