//! Регрессия: зеркало минимапы принадлежит табу и догоняет его
//! буфер, а не остаётся текстом последнего открытого файла.

#[path = "editor_delete_tests.rs"]
mod deletion;
use super::{new_mirror, sync_mirror};
use crate::state::editor_tab::EditorTab;
use gpui::{AppContext as _, Entity, TestAppContext, VisualTestContext};
use gpui_component::input::EditorState as CodeEditorState;

fn tab(path: &str, text: &str, cx: &mut VisualTestContext) -> EditorTab {
    let (input, minimap) = cx.update(|window, cx| {
        let input = cx.new(|cx| {
            let mut st = CodeEditorState::new(window, cx).language("rust");
            st.set_value(text.to_string(), window, cx);
            st
        });
        let minimap = new_mirror("rust", Default::default(), text.to_string(), window, cx);
        (input, minimap)
    });
    EditorTab {
        path: path.into(),
        place: Default::default(),
        ticket: 0,
        input,
        minimap,
        minimap_stale: false,
        indent: Default::default(),
        reload_error: None,
        dirty: false,
        base: None,
        edit_revision: 0,
        reported_edit: None,
        document_owner: crate::state::extension_documents::owner(),
        eol: "LF",
        last_used: std::time::Instant::now(),
        pinned: false,
        _sub: gpui::Subscription::new(|| {}),
    }
}

fn text(e: &Entity<CodeEditorState>, cx: &mut VisualTestContext) -> String {
    cx.update(|_, cx| e.read(cx).value().to_string())
}

struct Blank;
impl gpui::Render for Blank {
    fn render(
        &mut self,
        _: &mut gpui::Window,
        _: &mut gpui::Context<Self>,
    ) -> impl gpui::IntoElement {
        gpui::Empty
    }
}

fn window(cx: &mut TestAppContext) -> &mut VisualTestContext {
    cx.update(gpui_component::init);
    let w = cx.add_window(|_, _| Blank);
    VisualTestContext::from_window(*w, cx).into_mut()
}

#[gpui::test]
fn each_tab_keeps_its_own_mirror(cx: &mut TestAppContext) {
    let cx = window(cx);
    let a = tab("a.rs", "fn a() {}\n", cx);
    let b = tab("b.rs", "fn b() {}\n", cx);
    // Открытие b не трогает зеркало a: раньше зеркало было одно на редактор
    assert_eq!(text(&a.minimap, cx), "fn a() {}\n");
    assert_eq!(text(&b.minimap, cx), "fn b() {}\n");
}

#[gpui::test]
fn stale_mirror_catches_up_with_edits(cx: &mut TestAppContext) {
    let cx = window(cx);
    let mut t = tab("a.rs", "one\n", cx);
    cx.update(|window, cx| {
        t.input.update(cx, |st, cx| {
            st.set_value("one\ntwo\n".to_string(), window, cx)
        });
    });
    // Без метки синхронизации нет: копия текста только по событию Change
    cx.update(|window, cx| sync_mirror(&mut t, window, cx));
    assert_eq!(text(&t.minimap, cx), "one\n");
    t.minimap_stale = true;
    cx.update(|window, cx| sync_mirror(&mut t, window, cx));
    assert_eq!(text(&t.minimap, cx), "one\ntwo\n");
    assert!(!t.minimap_stale);
}

#[gpui::test]
fn editor_close_tracks_exact_buffers_across_reorder_and_new_edits(cx: &mut TestAppContext) {
    use crate::state::editor_close::close_request;
    let cx = window(cx);
    let mut tabs = [tab("a.rs", "one", cx), tab("b.rs", "two", cx)];
    tabs[0].dirty = true;
    let (clean, body) = close_request(&tabs, |index| index > 0);
    assert!(body.is_none());
    assert_eq!(clean, [tabs[1].revision()]);
    let (closing, body) = close_request(&tabs, |_| true);
    assert!(body.unwrap().contains("a.rs"));
    tabs.swap(0, 1);
    assert!(closing.contains(&tabs[1].revision()));
    tabs[1].edit_revision += 1;
    assert!(!closing.contains(&tabs[1].revision()));
    tabs[0] = tab("b.rs", "two", cx);
    assert!(!closing.contains(&tabs[0].revision()));
}

#[gpui::test]
fn session_batch_opens_follow_host_fallback(cx: &mut TestAppContext) {
    use crate::{host_link::ShellEvent, state::model::RootView};
    use serde_json::json;
    let cx = window(cx);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let snapshot = |id: &str| {
        ShellEvent::Sessions(json!({
            "projects":[],
            "sessions":(["a","b"].map(|name|json!({
               "id":name,"name":name,"projectId":name,"lastOpened":1,"createdAt":1,"open":true
            }))),
            "activeSessionId":id
        }))
    };
    cx.update(|_, cx| {
        root.update(cx, |root, cx| {
            root.apply(snapshot("a"), cx);
            root.layout.sidebar_width_px = 321.;
            root.apply(snapshot("b"), cx);
            root.layout.sidebar_width_px = 456.;
            root.apply(snapshot("a"), cx);
            assert_eq!(root.layout.sidebar_width_px, 321.);
            assert_eq!(root.ed.editor_tabs_session.as_deref(), Some("a"));
        })
    });
}

#[gpui::test]
fn session_batch_opens_stashed_drafts_block_removal_and_update(cx: &mut TestAppContext) {
    use crate::{events::CzEvent, host_link::ShellEvent, state::model::RootView};
    use serde_json::json;
    let cx = window(cx);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let dir = crate::test_temp::dir("guard-draft");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("draft.rs");
    std::fs::write(&path, "disk").unwrap();
    let mut editor = tab(path.to_str().unwrap(), "draft", cx);
    editor.base = crate::editor_file::read(&path).unwrap().base;
    editor.dirty = true;
    cx.update(|_, cx| {
        root.update(cx, |root, cx| {
            root.sessions = Some(
                serde_json::from_value(json!({
                "projects":[],
                "sessions":[{"id":"a","name":"a","projectId":"x","lastOpened":1,"createdAt":1}],
                "activeSessionId":null
                }))
                .unwrap(),
            );
            root.ed
                .editor_tabs_stash
                .insert("a".into(), (vec![editor], 0));
            assert!(!root.guard_removal("x", true, cx));
            assert!(!root.guard_removal("a", false, cx));
            assert!(root.guard_removal("y", true, cx));
            let old = root.dirty_revisions();
            root.ed.editor_tabs_stash.get_mut("a").unwrap().0[0].edit_revision += 1;
            root.discard_and_quit(&old, cx);
            assert!(root.saving_for_quit.is_none());
            root.apply(ShellEvent::Cz(CzEvent::UpdateReady(dir.join("fake"))), cx);
            assert!(root.ed.owners.installer.is_none());
            assert!(!root.ed.owners.launching);
            root.pending_quit = true;
            assert!(!root.allow_removal(cx));
            assert_eq!(root.unsaved_files().len(), 1);
            assert_eq!(std::fs::read(&path).unwrap(), b"disk");
        })
    });
}

#[path = "extension_document_tests.rs"]
mod extension_document_tests;

#[path = "editor_batch_tests.rs"]
mod batches;

#[path = "editor_recovery_tests.rs"]
mod recovery;

#[path = "editor_move_tests.rs"]
mod moved;

#[path = "editor_move_race.rs"]
mod race;

#[gpui::test]
fn file_guard_switch_prevents_cross_project_undo(cx: &mut TestAppContext) {
    use crate::{
        host_link::{FsUndo, ShellEvent},
        state::model::RootView,
    };
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    view.update(cx, |root, cx| {
        let snap = |active: &str| {
            ShellEvent::Sessions(serde_json::json!({
                "projects":[],"sessions":(["a","b"].map(|id|serde_json::json!({
                    "id":id,"name":id,"projectId":id,"open":true,"createdAt":1,"lastOpened":1
                }))),"activeSessionId":active
            }))
        };
        root.apply(snap("a"), cx);
        let path = crate::test_temp::dir("test-project-a");
        std::fs::create_dir_all(&path).unwrap();
        let action = FsUndo::Create(path.display().to_string());
        root.fs_undo
            .push(crate::file_undo::Record::capture(root.undo_project().unwrap(), action).unwrap());
        root.apply(snap("b"), cx);
        assert!(root.take_undo().is_none());
        root.apply(snap("a"), cx);
        assert!(root.take_undo().is_some());
    });
}

#[path = "editor_fallback_tests.rs"]
mod fallback;

#[path = "disk_change_tests.rs"]
mod disk_change_tests;
#[path = "editor_mirror_tests.rs"]
mod mirror;
#[path = "editor_reload_tests.rs"]
mod reload;
