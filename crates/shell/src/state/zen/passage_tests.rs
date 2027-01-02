//! From the panels to the chats and back: with a page that is behind, and without.

use super::LIMIT;
use crate::events::ZenEvent;
use crate::host::webview_documents::{CHAT_VIEW_ID, chat_view_of};
use crate::host_link::ShellEvent;
use crate::root::RootView;
use crate::state::loader_cover::CoverFrame;
use crate::web::{held, outdated};
use gpui::{AppContext as _, Entity, TestAppContext};

const CONSOLE: &str = "passage-console";

fn open(cx: &mut TestAppContext, chats: &[&str]) -> Entity<RootView> {
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    root.update(cx, |root, cx| {
        let sessions: Vec<_> = chats
            .iter()
            .map(|id| {
                serde_json::json!({ "id": id, "name": id, "projectId": "p",
                    "open": true, "createdAt": 1, "lastOpened": 1 })
            })
            .collect();
        let list = serde_json::json!({ "projects": [], "sessions": sessions,
            "activeSessionId": chats[0] });
        root.apply(ShellEvent::Sessions(list), cx);
        root.zen.on = false;
        // As the person has left the canvas the last time.
        root.zen.seen = chats.iter().map(|id| chat_view_of(id)).collect();
        root.zen.all = root.zen.seen.clone();
    });
    root
}

#[gpui::test]
fn chats_that_missed_nothing_are_there_at_once(cx: &mut TestAppContext) {
    let root = open(cx, &["passage-a", "passage-b"]);
    root.update(cx, |root, cx| {
        root.change_zen(ZenEvent::Toggle, cx);
        assert!(root.zen_shown() && root.zen.passage.is_none());
    });
}

#[gpui::test]
fn an_old_picture_of_a_chat_never_comes_on_the_screen(cx: &mut TestAppContext) {
    let root = open(cx, &["passage-c", "passage-d", "passage-e"]);
    let [c, d, e] = ["passage-c", "passage-d", "passage-e"].map(chat_view_of);
    outdated::missed(&c, 1);
    outdated::missed(&d, 1);
    root.update(cx, |root, cx| {
        root.change_zen(ZenEvent::Toggle, cx);
        assert!(
            !root.zen_shown(),
            "the panels stay until the chats caught up"
        );
        assert!(root.zen_wanted(), "and the button answers at once");
        assert_eq!(
            root.zen_passage_pages(),
            [c.clone(), d.clone()],
            "only these wake"
        );
        assert!(!root.zen_passage_pages().contains(&e));
        held::type_in(&c, "x");
        assert_eq!(
            held::waiting(),
            "x",
            "typed meanwhile, it is kept for the chat"
        );
        assert!(outdated::current(&c, 1));
        root.change_zen(ZenEvent::Current(c.clone()), cx);
        assert!(!root.zen_shown(), "the other one is still behind");
        assert!(outdated::current(&d, 1));
        root.change_zen(ZenEvent::Current(d), cx);
        assert!(root.zen_shown() && root.zen.passage.is_none());
        held::type_in(&c, "y");
        assert_eq!(held::waiting(), "xy", "and stays in one piece");
    });
}

#[gpui::test]
fn a_silent_page_stands_under_its_cover_and_holds_up_nobody(cx: &mut TestAppContext) {
    let root = open(cx, &["passage-f"]);
    let view = chat_view_of("passage-f");
    outdated::missed(&view, 1);
    root.update(cx, |root, cx| root.change_zen(ZenEvent::Toggle, cx));
    cx.executor().advance_clock(LIMIT);
    cx.run_until_parked();
    root.update(cx, |root, _| {
        assert!(root.zen_shown());
        let now = std::time::Instant::now();
        root.zen.there.insert(view.clone(), (1, 1));
        root.zen
            .queue_visible(now, |_| crate::web::PanelLoad::Ready);
        assert_eq!(
            root.zen.veil(&view, now),
            1.0,
            "not the picture from before"
        );
        assert!(outdated::current(&view, 1));
        assert_eq!(root.zen.veil(&view, now), 1.0, "it opens from here");
        let later = now + std::time::Duration::from_secs(1);
        assert_eq!(root.zen.veil(&view, later), 0.0);
    });
}

#[gpui::test]
fn a_chat_seen_as_a_console_stands_anew_each_time(cx: &mut TestAppContext) {
    let root = open(cx, &["passage-i"]);
    let view = chat_view_of("passage-i");
    root.update(cx, |root, cx| {
        for console in [false, true] {
            root.zen.console = console;
            root.zen.on = true;
            root.zen.there.insert(view.clone(), (1, 1));
            root.set_zen(false, None, cx);
            assert_eq!(root.zen.there.contains_key(&view), !console);
        }
    });
}

/// What the panel has missed is one for the whole process, and tests run side by
/// side: those that leave the canvas wait for each other.
fn panel() -> std::sync::MutexGuard<'static, ()> {
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let one = ONE.lock();
    one.unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// On the canvas, and the panel of the chat has an old picture.
fn with_late_panel(
    cx: &mut TestAppContext,
    chats: &[&str],
    missed: u64,
    run: impl FnOnce(&mut RootView, &mut gpui::Context<RootView>),
) {
    let _one = panel();
    let root = open(cx, chats);
    root.update(cx, |root, cx| {
        root.change_zen(ZenEvent::Toggle, cx);
        held::leave();
        outdated::missed(CHAT_VIEW_ID, missed);
        run(root, cx);
        assert!(root.zen_shown(), "the panel is still behind");
        assert!(outdated::current(CHAT_VIEW_ID, missed));
        root.change_zen(ZenEvent::Current(CHAT_VIEW_ID.into()), cx);
        assert!(!root.zen_shown());
    });
}

fn active(root: &RootView) -> Option<&str> {
    root.active_session().map(String::as_str)
}

/// Whose the text is in the end.
fn texts() -> Vec<String> {
    held::leave();
    held::drafts()
}

#[gpui::test]
fn letters_after_open_alone_are_for_that_chat(cx: &mut TestAppContext) {
    with_late_panel(cx, &["alone-a", "alone-b"], 21, |root, cx| {
        root.change_zen(ZenEvent::Alone("alone-b".into()), cx);
        // The page he wrote in before still has the keyboard.
        held::type_in(&chat_view_of("alone-a"), "he");
        assert_eq!(held::waiting(), "he");
        root.ask_for_chat();
        // The list of the host still names the chat before.
        let mut list = serde_json::to_value(root.sessions.as_ref().unwrap()).unwrap();
        list["activeSessionId"] = serde_json::json!("alone-a");
        root.apply(ShellEvent::Sessions(list), cx);
        held::type_in(&chat_view_of("alone-a"), "llo");
        assert!(held::drafts().is_empty());
    });
    assert_eq!(held::waiting(), "hello", "in one piece, for its page");
    assert_eq!(texts(), ["alone-b: hello"]);
}

#[gpui::test]
fn a_later_choice_on_the_way_back_wins(cx: &mut TestAppContext) {
    for (card, chats) in [
        (false, ["later-a", "later-b", "later-c"]),
        (true, ["later-d", "later-e", "later-f"]),
    ] {
        let [a, b, c] = chats;
        with_late_panel(cx, &chats, 31 + u64::from(card), |root, cx| {
            root.change_zen(ZenEvent::Alone(b.into()), cx);
            held::type_in(&chat_view_of(a), "for b");
            let chosen = c.to_owned();
            if card {
                root.change_zen(ZenEvent::Pick(chosen), cx);
            } else {
                root.apply(ShellEvent::ActivateSession(chosen), cx);
            }
            held::type_in(&chat_view_of(c), "for c");
        });
        assert_eq!(held::waiting(), "for c");
        let texts = texts();
        let own = texts.iter().rev().take(2).rev();
        assert!(own.eq([&format!("{b}: for b"), &format!("{c}: for c")]));
    }
}

#[gpui::test]
fn letters_on_the_way_back_wait_for_the_panel_of_the_same_chat(cx: &mut TestAppContext) {
    with_late_panel(cx, &["same-a", "same-b"], 41, |root, cx| {
        root.change_zen(ZenEvent::Toggle, cx);
        held::type_in(&chat_view_of("same-a"), "he");
        // The person presses the card he is in once more.
        root.change_zen(ZenEvent::Pick("same-a".into()), cx);
        held::type_in(&chat_view_of("same-a"), "llo");
        assert_eq!(active(root), Some("same-a"));
    });
    assert_eq!(held::waiting(), "hello");
    assert_eq!(texts(), ["same-a: hello"]);
}

#[gpui::test]
fn a_tab_on_the_way_in_takes_the_letters_that_follow(cx: &mut TestAppContext) {
    let root = open(cx, &["way-a", "way-b"]);
    let late = chat_view_of("way-a");
    outdated::missed(&late, 1);
    root.update(cx, |root, cx| {
        root.change_zen(ZenEvent::Toggle, cx);
        held::type_in(CHAT_VIEW_ID, "for a");
        root.apply(ShellEvent::ActivateSession("way-b".into()), cx);
        held::type_in(CHAT_VIEW_ID, "for");
        assert!(!root.zen_shown() && outdated::current(&late, 1));
        root.change_zen(ZenEvent::Current(late), cx);
        assert!(root.zen_shown());
        held::type_in(&chat_view_of("way-a"), " b");
    });
    assert_eq!(texts(), ["way-a: for a", "way-b: for b"]);
}

#[gpui::test]
fn the_way_back_waits_for_the_panel_of_the_chat(cx: &mut TestAppContext) {
    let _one = panel();
    let root = open(cx, &["passage-g", "passage-h"]);
    root.update(cx, |root, cx| {
        root.change_zen(ZenEvent::Toggle, cx);
        root.change_zen(ZenEvent::Toggle, cx);
        assert!(!root.zen_shown() && root.zen.passage.is_none());
        root.change_zen(ZenEvent::Toggle, cx);
        outdated::missed(CHAT_VIEW_ID, 7);
        root.change_zen(ZenEvent::Alone("passage-h".into()), cx);
        assert!(root.zen_shown() && !root.zen_wanted());
        // A second press does not wait for the first.
        root.change_zen(ZenEvent::Toggle, cx);
        assert!(root.zen_shown() && root.zen_wanted());
        root.change_zen(ZenEvent::Alone("passage-h".into()), cx);
        assert!(outdated::current(CHAT_VIEW_ID, 7));
        root.change_zen(ZenEvent::Current(CHAT_VIEW_ID.into()), cx);
        assert!(!root.zen_shown());
        assert_eq!(root.active_session().map(String::as_str), Some("passage-h"));
        // And a late one stands under its cover.
        root.change_zen(ZenEvent::Toggle, cx);
        outdated::missed(CHAT_VIEW_ID, 8);
        outdated::missed(CONSOLE, 1);
        assert!(!root.zen_leaves() && !root.zen_left_behind(CONSOLE));
        root.change_zen(ZenEvent::Toggle, cx);
        assert!(root.zen_leaves(), "the panels catch up from the press on");
        assert_eq!(
            root.zen_passage_pages(),
            [CHAT_VIEW_ID],
            "and hold up nobody"
        );
    });
    cx.executor().advance_clock(LIMIT);
    cx.run_until_parked();
    root.update(cx, |root, cx| {
        assert!(!root.zen_shown() && !root.zen_leaves());
        assert!(root.zen_left_behind(CONSOLE), "not the picture from before");
        assert!(!root.zen_left_behind("passage-other-panel"));
        assert!(outdated::current(CONSOLE, 1));
        assert!(!root.zen_left_behind(CONSOLE));
        assert_eq!(root.chat_cover_frame(), CoverFrame::Quiet);
        // The page had this chat all along, its picture is still the old one.
        let now = std::time::Instant::now();
        root.chat_cover = Some((now, Some(now)));
        assert_eq!(root.chat_cover_frame(), CoverFrame::Quiet);
        assert!(outdated::current(CHAT_VIEW_ID, 8));
        root.change_zen(ZenEvent::Current(CHAT_VIEW_ID.into()), cx);
        assert_eq!(root.chat_cover_frame(), CoverFrame::Hidden);
    });
}
