//! The host can answer true about the page that replaced the one we asked.
//! Control both sides of that interval without a real host or a wall-clock wait.
use super::*;
use crate::host::webview_documents::CHAT_VIEW_ID as VIEW;
use crate::host::{view_resolution, webview_owner, webview_page, webview_state};
use crate::state::loader_cover::{CoverFrame, cover_step};
use gpui::{AppContext as _, TestAppContext};
use smol::channel::{Receiver, Sender, unbounded};
use std::time::Instant;

enum Change {
    FirstPage,
    Renderer,
    Host,
    AfterAnswer,
    Retry,
    OtherChat,
    Closed,
    Direct,
    NoAnswer,
}

fn start(root: &RootView, cx: &mut Context<RootView>) -> Receiver<Sender<bool>> {
    let (calls, requests) = unbounded();
    root.watch_with(cx, move |chat| {
        assert_eq!(chat, "A");
        let (send, receive) = unbounded();
        calls.try_send(send).unwrap();
        async move { receive.recv().await.unwrap() }
    });
    requests
}

fn check(cx: &mut TestAppContext, change: Change) {
    let _serial = view_resolution::serial_test();
    let owner = webview_owner::key(VIEW);
    webview_page::forget(&owner);
    webview_state::forget(VIEW);
    let publish = || {
        webview_state::bind(VIEW, "test");
        webview_page::publish(&owner, "page-1", vec![]);
    };
    if !matches!(change, Change::FirstPage) {
        publish();
    }
    cx.update(gpui_component::init);
    let clock = cx.background_executor.clone();
    let (tx, _rx) = unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    let calls = root.update(cx, |root, cx| {
        root.session_select.store.ready();
        root.sessions = Some(
            serde_json::from_value(serde_json::json!({
                "projects": [], "sessions": [], "activeSessionId": "A"
            }))
            .unwrap(),
        );
        // Return from Zen: no new numbered switch and no keys left to release.
        root.chat_comes("A");
        root.cover_target = Some("A".into());
        if matches!(change, Change::NoAnswer | Change::Retry) {
            root.chat_cover = Some((Instant::now() - Duration::from_secs(16), None));
        }
        if matches!(change, Change::Direct) {
            let n = root.session_select.begin("A");
            root.session_select.settled(n, Some(Some("A".into())));
        }
        crate::web::held::leave();
        start(root, cx)
    });
    clock.run_until_parked();
    let response = calls.try_recv().unwrap();
    let mut next = None;
    match change {
        Change::FirstPage => publish(),
        Change::Renderer => webview_state::begin_document(VIEW),
        Change::Host => webview_page::publish(&owner, "page-2", vec![]),
        Change::AfterAnswer => {}
        Change::Retry => root.update(cx, |root, cx| {
            root.apply(ShellEvent::RetryChatSwitch, cx);
            let n = root.session_select.generation;
            assert!(n > 0);
            let premature = start(root, cx);
            assert!(premature.is_closed());
            root.session_select.settled(n, Some(Some("A".into())));
            next = Some(start(root, cx));
        }),
        Change::OtherChat => root.update(cx, |root, _| {
            root.chat_comes("B");
            root.cover_target = Some("B".into());
            root.session_select.begin("B");
        }),
        Change::Closed => root.update(cx, |root, cx| {
            root.apply(
                ShellEvent::Sessions(serde_json::json!({
                    "projects": [], "sessions": [], "activeSessionId": null
                })),
                cx,
            );
            assert!(root.cover_target.is_none());
        }),
        Change::Direct => root.update(cx, |root, cx| {
            let env = serde_json::json!({"owner":owner,"page":"page-1",
                "document":webview_state::document(VIEW)});
            let shown = serde_json::json!({"session":"A","choice":root.session_select.generation});
            let proof = Confirmation::from_page(VIEW, &env, &shown).unwrap();
            root.apply(ShellEvent::ChatBound(proof), cx);
            assert!(matches!(root.chat_cover, Some((_, Some(_)))));
        }),
        Change::NoAnswer => root.update(cx, |root, _| {
            assert_eq!(
                cover_step(
                    root.chat_cover,
                    root.cover_timeout(),
                    kamin_metrics::WAIT_QUIET
                ),
                CoverFrame::Failed
            );
        }),
    }
    response
        .try_send(!matches!(change, Change::NoAnswer))
        .unwrap();
    if matches!(change, Change::AfterAnswer) {
        webview_state::begin_document(VIEW);
    }
    clock.run_until_parked();
    root.update(cx, |root, _| match change {
        Change::Closed => assert!(root.chat_cover.is_none()),
        Change::Direct => assert!(matches!(root.chat_cover, Some((_, Some(_))))),
        _ => assert!(matches!(root.chat_cover, Some((_, None)))),
    });
    if matches!(change, Change::NoAnswer) {
        assert!(calls.is_empty(), "no busy loop on refusal");
        clock.advance_clock(Duration::from_millis(100));
        clock.run_until_parked();
    }
    if matches!(change, Change::OtherChat | Change::Closed | Change::Direct) {
        assert!(calls.is_closed() && calls.is_empty());
    } else {
        if next.is_some() {
            assert!(calls.is_closed() && calls.is_empty(), "old Retry retired");
        }
        let live = next.as_ref().unwrap_or(&calls);
        live.try_recv()
            .expect("a fresh query")
            .try_send(true)
            .unwrap();
        clock.run_until_parked();
        root.update(cx, |root, _| {
            assert!(matches!(root.chat_cover, Some((_, Some(_)))))
        });
        assert!(live.is_closed() && live.is_empty(), "no queries at rest");
    }
    crate::web::held::leave();
    webview_page::forget(&owner);
    webview_state::forget(VIEW);
}

#[gpui::test]
fn first_page_appears_during_query(cx: &mut TestAppContext) {
    check(cx, Change::FirstPage);
}

#[gpui::test]
fn renderer_navigates_during_query(cx: &mut TestAppContext) {
    check(cx, Change::Renderer);
}

#[gpui::test]
fn host_republishes_during_query(cx: &mut TestAppContext) {
    check(cx, Change::Host);
}

#[gpui::test]
fn navigation_between_answer_and_ui_dispatch(cx: &mut TestAppContext) {
    check(cx, Change::AfterAnswer);
}

#[gpui::test]
fn retry_gets_an_independent_query(cx: &mut TestAppContext) {
    check(cx, Change::Retry);
}

#[gpui::test]
fn selecting_another_chat_stops_the_old_queries(cx: &mut TestAppContext) {
    check(cx, Change::OtherChat);
}

#[gpui::test]
fn closing_the_chat_retires_its_wait(cx: &mut TestAppContext) {
    check(cx, Change::Closed);
}

#[gpui::test]
fn the_page_can_open_while_a_query_is_pending(cx: &mut TestAppContext) {
    check(cx, Change::Direct);
}

#[gpui::test]
fn a_negative_answer_backs_off_and_a_late_one_can_open(cx: &mut TestAppContext) {
    check(cx, Change::NoAnswer);
}
