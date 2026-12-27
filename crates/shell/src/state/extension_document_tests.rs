//! Exercise document requests with real inputs and asynchronous disk work.
use super::*;
use crate::state::{extension_documents::Action, model::RootView};
use serde_json::json;

fn fixture(text: &str, cx: &mut VisualTestContext) -> EditorTab {
    let dir = crate::test_temp::dir("extension-documents");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(crate::state::extension_documents::owner().replace(':', "-"));
    std::fs::write(&path, "original").unwrap();
    let mut tab = tab(path.to_str().unwrap(), text, cx);
    tab.base = crate::editor_file::read(&path).unwrap().base;
    tab.dirty = true;
    tab
}

fn save(tab: &EditorTab) -> Action {
    let target = json!({
        "uri": tab.path,
        "owner": tab.document_owner,
        "version": tab.edit_revision,
        "complete": true
    });
    Action::parse("kamin:editor:save", &[target]).unwrap()
}

fn perform(root: &Entity<RootView>, cx: &mut VisualTestContext, action: Action) -> bool {
    let result = std::rc::Rc::new(std::cell::Cell::new(None));
    root.update(cx, |r, cx| {
        r.submit_document(
            action,
            crate::state::extension_documents::Reply::Test(result.clone()),
            cx,
        );
    });
    cx.run_until_parked();
    result.get().expect("document request completed")
}

#[gpui::test]
fn extension_documents_refuse_stale_owner_revision_preview_and_disk(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let original = fixture("edits", cx);
    let mut alternate = tab(&original.path, "another", cx);
    alternate.base = original.base;
    alternate.dirty = true;
    let path = original.path.clone();
    let first = save(&original);
    root.update(cx, |r, _| {
        r.ed.editor_tabs = vec![alternate];
        r.ed.editor_tabs_stash
            .insert("inactive".into(), (vec![original], 0));
    });
    assert!(!perform(&root, cx, first.clone()));
    assert!(!perform(&root, cx, Action::SaveAll));
    assert_eq!(std::fs::read(&path).unwrap(), b"original");
    let fresh = root.update(cx, |r, _| {
        assert_eq!(r.dirty_revisions().len(), 2);
        r.ed.editor_tabs.clear();
        let t = &mut r.ed.editor_tabs_stash.get_mut("inactive").unwrap().0[0];
        t.edit_revision += 1;
        save(t)
    });
    assert!(!perform(&root, cx, first));
    std::fs::write(&path, "outside").unwrap();
    assert!(!perform(&root, cx, fresh.clone()));
    assert_eq!(std::fs::read(&path).unwrap(), b"outside");
    std::fs::write(&path, "original").unwrap();
    root.update(cx, |r, _| {
        r.ed.editor_tabs_stash.get_mut("inactive").unwrap().0[0].base = None
    });
    assert!(!perform(&root, cx, fresh));
}

#[gpui::test]
fn extension_documents_all_commits_stashed_buffers_after_preflight(cx: &mut TestAppContext) {
    let cx = window(cx);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let active = fixture("active", cx);
    let inactive = fixture("stashed", cx);
    let a = active.path.clone();
    let b = inactive.path.clone();
    let saved = save(&active);
    root.update(cx, |r, _| {
        r.ed.editor_tabs = vec![active];
        r.ed.editor_tabs_stash
            .insert("inactive".into(), (vec![inactive], 0));
    });
    std::fs::write(&b, "outside").unwrap();
    assert!(!perform(&root, cx, Action::SaveAll));
    assert_eq!(std::fs::read(&a).unwrap(), b"active");
    assert_eq!(std::fs::read(&b).unwrap(), b"outside");
    root.read_with(cx, |view, cx| {
        let inactive = &view.ed.editor_tabs_stash["inactive"].0[0];
        assert!(!view.ed.editor_tabs[0].dirty);
        assert!(inactive.dirty);
        assert_eq!(inactive.input.read(cx).text().to_string(), "stashed");
    });
    std::fs::write(&b, "original").unwrap();
    assert!(perform(&root, cx, Action::SaveAll));
    assert_eq!(std::fs::read(&a).unwrap(), b"active");
    assert_eq!(std::fs::read(&b).unwrap(), b"stashed");
    root.update(cx, |r, _| assert!(r.dirty_revisions().is_empty()));
    assert!(perform(&root, cx, saved));
}

#[gpui::test]
fn extension_documents_batch_changes_the_buffer_once_and_can_be_undone(cx: &mut TestAppContext) {
    let original = "abc\n".repeat(300);
    let tab = fixture(&original, window(cx));
    struct Host(Entity<CodeEditorState>);
    impl gpui::Render for Host {
        fn render(
            &mut self,
            _: &mut gpui::Window,
            _: &mut gpui::Context<Self>,
        ) -> impl gpui::IntoElement {
            use gpui::Styled;
            gpui_component::input::Editor::new(&self.0).h_full()
        }
    }
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    let w = cx.add_window(|window, cx| {
        gpui_component::Root::new(cx.new(|_| Host(tab.input.clone())), window, cx)
    });
    let mut visual = VisualTestContext::from_window(*w, cx);
    visual.simulate_resize(gpui::size(gpui::px(500.), gpui::px(240.)));
    visual.run_until_parked();
    let input = tab.input.clone();
    visual.update(|_, cx| {
        input.update(cx, |st, cx| {
            st.set_selected_range(80..82, cx);
            st.set_scroll_offset(gpui::point(gpui::px(0.), gpui::px(-380.)), cx);
        })
    });
    visual.run_until_parked();
    let before = visual.update(|_, cx| input.read(cx).scroll_offset());
    assert!(before.y < gpui::px(0.));
    let path = tab.path.clone();
    let edit =
        |a, b| json!({"range":{"startLine":0,"startChar":a,"endLine":0,"endChar":b},"text":"!"});
    let batch = json!({
        "uri": tab.path,
        "owner": tab.document_owner,
        "version": 0,
        "complete": true,
        "edits": [edit(2,3),edit(0,0)]
    });
    let action = Action::parse("kamin:editor:applyVersionedEdits", &[batch]).unwrap();
    root.update(cx, |r, _| r.ed.editor_tabs = vec![tab]);
    let result = std::rc::Rc::new(std::cell::Cell::new(None));
    root.update(&mut visual, |r, cx| {
        r.submit_document(
            action.clone(),
            crate::state::extension_documents::Reply::Test(result.clone()),
            cx,
        );
        input.update(cx, |st, cx| st.set_selected_range(84..86, cx));
    });
    visual.run_until_parked();
    assert_eq!(result.get(), Some(true));
    root.update(cx, |r, _| {
        assert_eq!(r.ed.editor_tabs[0].edit_revision, 1);
        assert!(r.ed.editor_tabs[0].dirty);
    });
    assert!(!perform(&root, &mut visual, action));
    visual.run_until_parked();
    visual.update(|_, cx| {
        let st = input.read(cx);
        assert_eq!(
            (st.selected_range(), st.cursor(), st.scroll_offset()),
            (85..87, 87, before)
        );
    });
    assert!(text(&input, &mut visual).starts_with("!ab!"));
    assert_eq!(std::fs::read(&path).unwrap(), b"original");
    visual.update(|window, cx| {
        use gpui::Focusable as _;
        window.focus(&input.read(cx).focus_handle(cx), cx);
    });
    visual.run_until_parked();
    visual.dispatch_action(gpui_component::input::Undo);
    visual.run_until_parked();
    assert_eq!(text(&input, &mut visual), original);
}

#[path = "document_burst.rs"]
mod burst;

#[path = "editor_write_tests.rs"]
mod writes;

#[path = "document_notifications.rs"]
mod notifications;

#[path = "save_all_tests.rs"]
mod save_all;
