//! Test the actual input subscription and delivery of queued change events.
use super::*;
use crate::events::EdEvent;
use crate::host_link::ShellEvent;

fn opened(cx: &mut TestAppContext, mode: usize) -> (Entity<RootView>, VisualTestContext, String) {
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    let w = cx.add_window(|window, cx| gpui_component::Root::new(cx.new(|_| Blank), window, cx));
    let mut visual = VisualTestContext::from_window(*w, cx);
    let dir = crate::test_temp::dir(&format!(
        "editor-notifications-{mode}-{:?}",
        std::thread::current().id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("target.rs");
    std::fs::write(&file, "original").unwrap();
    let path = file.display().to_string();
    visual.update(|window, cx| {
        root.update(cx, |r, cx| {
            r.ed.editor_tabs_session = Some("active".into());
            let mut open = |r: &mut RootView, path: String| {
                r.open_owned(path.clone(), None);
                let id = r.ed.owners.pending[0].ticket;
                r.apply(
                    ShellEvent::Ed(EdEvent::FileOpened(
                        id,
                        crate::editor_file::read(path).unwrap(),
                    )),
                    cx,
                );
                r.frame_editor_open(window, cx);
            };
            open(r, path.clone());
            if mode == 2 {
                let tabs = std::mem::take(&mut r.ed.editor_tabs);
                r.ed.editor_tabs_stash.insert("other".into(), (tabs, 0));
            }
            if mode != 0 {
                let sibling = dir.join("sibling.txt");
                std::fs::write(&sibling, "sibling").unwrap();
                open(r, sibling.display().to_string());
            }
        })
    });
    visual.run_until_parked();
    (root, visual, path)
}
fn target(r: &RootView, mode: usize) -> &EditorTab {
    if mode == 2 {
        &r.ed.editor_tabs_stash["other"].0[0]
    } else {
        &r.ed.editor_tabs[0]
    }
}

#[gpui::test]
fn extension_documents_active_save_without_delay(cx: &mut TestAppContext) {
    roundtrip(cx, 0)
}
#[gpui::test]
fn extension_documents_background_tab_save_without_delay(cx: &mut TestAppContext) {
    roundtrip(cx, 1)
}
#[gpui::test]
fn extension_documents_stashed_save_without_delay(cx: &mut TestAppContext) {
    roundtrip(cx, 2)
}

fn roundtrip(cx: &mut TestAppContext, mode: usize) {
    let (root, mut visual, path) = opened(cx, mode);
    let action=root.update(cx,|r,_|{
        let tab=target(r,mode);
        let batch=json!({
            "uri":path,"owner":tab.document_owner,"complete":true,"version":0,
            "edits":[{"range":{"startLine":0,"startChar":0,"endLine":0,"endChar":8},"text":"revised!"}]
        });
        Action::parse("kamin:editor:applyVersionedEdits",&[batch]).unwrap()
    });
    assert!(perform(&root, &mut visual, action));
    let save_now = root.update(cx, |r, _| {
        assert_eq!(target(r, mode).edit_revision, 1);
        save(target(r, mode))
    });
    assert!(perform(&root, &mut visual, save_now));
    root.update(cx, |r, _| assert!(!target(r, mode).dirty));
    assert_eq!(std::fs::read(&path).unwrap(), b"revised!");
}
#[gpui::test]
fn extension_documents_typing_and_reload_each_advance_once(cx: &mut TestAppContext) {
    let (root, mut visual, path) = opened(cx, 0);
    std::fs::write(&path, "changed").unwrap();
    visual.update(|window, cx| {
        root.update(cx, |r, cx| {
            r.ed.pending_reload.push(path);
            r.frame_editor_reload(window, cx);
        })
    });
    visual.run_until_parked();
    visual.update(|window, cx| root.update(cx, |r, cx| r.frame_editor_reload(window, cx)));
    visual.run_until_parked();
    visual.update(|window, cx| {
        root.update(cx, |r, cx| {
            let tab = target(r, 0);
            assert_eq!(tab.edit_revision, 1);
            assert!(!tab.dirty);
            tab.input.update(cx, |st, cx| st.insert("x", window, cx));
        })
    });
    visual.run_until_parked();
    root.update(cx, |r, _| {
        assert_eq!(target(r, 0).edit_revision, 2);
        assert!(target(r, 0).dirty);
    });
}

#[gpui::test]
fn extension_documents_two_batches_before_input_delivery(cx: &mut TestAppContext) {
    let (root, mut visual, path) = opened(cx, 0);
    let immediate = root.update(cx, |r, cx| {
        for (version, text) in [(0, "first..."), (1, "second!!")] {
            let tab = target(r, 0);
            let edit = json!({
                "range": {"startLine":0,"startChar":0,"endLine":0,"endChar":8},
                "text": text
            });
            let request = json!({
                "uri": path, "owner": tab.document_owner,
                "complete": true, "version": version, "edits": [edit]
            });
            let action = Action::parse("kamin:editor:applyVersionedEdits", &[request]).unwrap();
            assert!(r.apply_before_notifications(action, cx));
        }
        assert_eq!(target(r, 0).edit_revision, 2);
        save(target(r, 0))
    });
    visual.run_until_parked();
    root.update(cx, |r, _| assert_eq!(target(r, 0).edit_revision, 2));
    assert!(perform(&root, &mut visual, immediate));
    assert_eq!(std::fs::read(&path).unwrap(), b"second!!");
}
