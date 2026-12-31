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

#[gpui::test]
fn typing_across_a_close_follows_the_decision_even_after_a_later_click(cx: &mut TestAppContext) {
    with_root(cx, |root, cx| {
        active(root, "a", cx);
        held::type_in(CHAT_VIEW_ID, "old");
        assert!(
            root.await_recipient("kamin:sessions:deactivate", &[json!("b")])
                .is_none()
        );
        let close = root
            .await_recipient("kamin:sessions:deactivate", &[json!("a")])
            .unwrap();
        held::type_in(CHAT_VIEW_ID, "between\r");
        root.chat_comes("c");
        held::type_in(CHAT_VIEW_ID, "new");
        root.accept_recipient(close, Some("b"));
        root.accept_recipient(close, Some("b"));
        assert_eq!(held::waiting(), "new");
        assert_eq!(held::drafts(), ["a: old", "b: between"]);
    });
}

#[gpui::test]
fn no_neighbour_offers_the_unsent_text_without_logging_it(cx: &mut TestAppContext) {
    with_root(cx, |root, cx| {
        active(root, "a", cx);
        let close = root
            .await_recipient("kamin:sessions:closeUnpinned", &[])
            .unwrap();
        held::type_in("", "private words\r");
        root.accept_recipient(close, None);
        assert!(!held::unsaved().is_empty());
        let toast = root.toasts.last().unwrap();
        assert!(toast.sticky && toast.message.contains("private words"));
        assert!(toast.message.starts_with("No chat was open for this text."));
        assert_eq!(toast.actions, ["Copy text"]);
        assert!(
            root.output
                .channels
                .iter()
                .all(|log| !log.buffer.contains("private words"))
        );
        root.copy_unsent(|_| false);
        let notice = root.toasts.last().unwrap();
        assert!(notice.sticky && notice.message.contains("Could not copy"));
        assert!(notice.message.contains("private words"));
        assert_eq!(notice.actions, ["Copy text"]);
        assert!(!held::unsaved().is_empty());
        root.copy_unsent(|text| {
            assert_eq!(text, "private words");
            let next = held::await_recipient();
            held::type_in("", "another line");
            held::recipient(next, None);
            true
        });
        let notice = root.toasts.last().unwrap();
        assert!(notice.message.contains("another line"));
        assert!(!notice.message.contains("private words"));
        assert!(!held::unsaved().is_empty());
        root.copy_unsent(|text| text == "another line");
        assert!(held::unsaved().is_empty());
        assert!(held::drafts().is_empty());
    });
}

#[gpui::test]
fn a_warm_tab_is_selectable_from_mouse_down_to_up_during_reconnect(cx: &mut TestAppContext) {
    with_root(cx, |root, cx| {
        active(root, "a", cx);
        root.wait_for_session_list();
        root.apply_sessions(ShellEvent::ChipPress("b".into(), 1., 1.), cx);
        root.wait_for_session_list();
        root.apply_sessions(ShellEvent::PressReleased, cx);
        assert_eq!(
            root.sessions.as_ref().unwrap().active_session_id.as_deref(),
            Some("b")
        );
        assert_eq!(root.session_select.pending(), Some((1, "b".into())));
        held::type_in(CHAT_VIEW_ID, "for b");
        assert_eq!(held::waiting(), "for b");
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
        let mut snap = serde_json::to_value(root.sessions.as_ref().unwrap()).unwrap();
        snap["shellChoice"] = json!(1);
        root.session_snapshot(snap, cx);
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
        let answer = Ok(json!({"activeSessionId":"b"}));
        root.apply_sessions(ShellEvent::SessionSelectSettled(1, answer), cx);
        the_keys_are_for_b(root);
    });
}
