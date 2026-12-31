//! Whose the keys are while the host says which chat is the active one.

use crate::host::webview_documents::CHAT_VIEW_ID;
use crate::root::RootView;
use crate::web::held;
use gpui::{AppContext as _, Context, TestAppContext};
use serde_json::json;

fn snapshot(root: &mut RootView, id: &str, open: &[&str], cx: &mut Context<RootView>) {
    let open: Vec<_> = (open.iter())
        .map(|id| {
            json!({"id": id, "name": id, "projectId": "p", "open": true,
                "lastOpened": 1, "createdAt": 1})
        })
        .collect();
    let snap = json!({"activeSessionId": id, "projects": [], "sessions": open});
    root.session_snapshot(snap, cx);
}

fn active(root: &mut RootView, id: &str, cx: &mut Context<RootView>) {
    snapshot(root, id, &["a", "b"], cx);
}

fn with_root(cx: &mut TestAppContext, run: impl FnOnce(&mut RootView, &mut Context<RootView>)) {
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    root.update(cx, run);
}

/// The program starts with `a`, which is late. "New Empty Session" makes `b`,
/// the person writes there and goes back.
#[gpui::test]
fn what_is_typed_belongs_to_the_chat_that_is_active_then(cx: &mut TestAppContext) {
    with_root(cx, |root, cx| {
        active(root, "a", cx);
        held::type_in(CHAT_VIEW_ID, "for a");
        active(root, "b", cx);
        held::type_in(CHAT_VIEW_ID, "for b\r");
        root.chat_comes("a");
        assert_eq!(held::waiting(), "", "nothing typed for b is pressed in a");
        assert_eq!(held::drafts(), ["a: for a", "b: for b"]);
    });
}

/// Letters typed before the program knows its chats.
#[gpui::test]
fn the_first_letters_are_for_the_chat_that_is_open(cx: &mut TestAppContext) {
    with_root(cx, |root, cx| {
        held::expect_first();
        held::type_in("", "early");
        active(root, "a", cx);
        assert_eq!(held::waiting(), "early");
        held::leave();
        assert_eq!(held::drafts(), ["a: early"]);
    });
}

#[gpui::test]
fn a_snapshot_that_names_the_same_chat_leaves_its_keys_alone(cx: &mut TestAppContext) {
    with_root(cx, |root, cx| {
        active(root, "a", cx);
        held::type_in(CHAT_VIEW_ID, "early");
        snapshot(root, "a", &["a", "b", "c"], cx);
        assert_eq!(held::waiting(), "early");
        assert!(held::drafts().is_empty());
    });
}

#[gpui::test]
fn a_choice_that_fails_gives_the_keys_to_the_chat_before_and_keeps_the_text(
    cx: &mut TestAppContext,
) {
    with_root(cx, |root, cx| {
        active(root, "a", cx);
        root.chat_comes("b");
        held::type_in(CHAT_VIEW_ID, "for b\r");
        root.chat_before_again(cx);
        assert_eq!(held::drafts(), ["b: for b"]);
        held::type_in(CHAT_VIEW_ID, "a");
        assert_eq!(held::waiting(), "a", "until its page says it is back");
    });
}

#[gpui::test]
fn close_after_acceptance_moves_cover_and_new_letters_together(cx: &mut TestAppContext) {
    with_root(cx, |root, cx| {
        active(root, "b", cx);
        root.chat_comes("a");
        root.cover_target = Some("a".into());
        let n = root.session_select.begin("a");
        root.sessions.as_mut().unwrap().active_session_id = Some("a".into());
        root.session_select.settled(n, Some(Some("a".into())));
        held::type_in(CHAT_VIEW_ID, "earlier");
        snapshot(root, "b", &["b"], cx);
        assert_eq!(root.cover_target.as_deref(), Some("b"));
        held::type_in(CHAT_VIEW_ID, "later");
        held::leave();
        assert_eq!(held::drafts(), ["a: earlier", "b: later"]);
    });
}
