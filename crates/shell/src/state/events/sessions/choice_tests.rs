//! Whose the keys are while the host says which chat is the active one.

use crate::host::webview_documents::CHAT_VIEW_ID;
use crate::host_link::ShellEvent;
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
        root.chat_before_again();
        assert_eq!(held::drafts(), ["b: for b"]);
        held::type_in(CHAT_VIEW_ID, "a");
        assert_eq!(held::waiting(), "a", "until its page says it is back");
    });
}

/// `b` is open, the person chooses `a`, and its page is late.
fn chooses_a(root: &mut RootView, cx: &mut Context<RootView>) {
    active(root, "b", cx);
    root.apply_sessions(ShellEvent::ActivateSession("a".into()), cx);
    held::type_in(CHAT_VIEW_ID, "for a\r");
}

fn the_keys_are_for_b(root: &RootView) {
    let snap = root.sessions.as_ref().unwrap();
    assert_eq!(snap.active_session_id.as_deref(), Some("b"));
    assert_eq!(held::drafts(), ["a: for a"]);
    held::type_in(CHAT_VIEW_ID, "for b");
    held::leave();
    assert_eq!(held::drafts(), ["a: for a", "b: for b"]);
}

#[gpui::test]
fn closing_the_chosen_chat_gives_the_keys_to_the_one_the_host_goes_to(cx: &mut TestAppContext) {
    with_root(cx, |root, cx| {
        chooses_a(root, cx);
        active(root, "a", cx);
        assert!(held::drafts().is_empty(), "the host took the choice");
        snapshot(root, "b", &["b"], cx);
        the_keys_are_for_b(root);
    });
}

/// The list of the host is no choice: the one of the person stands until the
/// host has answered it.
#[gpui::test]
fn the_chosen_chat_is_closed_before_the_host_answers(cx: &mut TestAppContext) {
    with_root(cx, |root, cx| {
        chooses_a(root, cx);
        snapshot(root, "b", &["b"], cx);
        assert_eq!(held::waiting(), "for a");
        let answer = Ok(Some("b".to_owned()));
        root.apply_sessions(ShellEvent::SessionSelectSettled(1, answer), cx);
        the_keys_are_for_b(root);
    });
}
