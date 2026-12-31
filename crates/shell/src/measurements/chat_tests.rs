//! Only a visible, distinct, accepted switch can contribute a page readiness sample.
use super::*;
use crate::host::webview_documents::CHAT_VIEW_ID as VIEW;
use crate::host::{
    shown::Confirmation, view_resolution, webview_owner, webview_page, webview_state,
};
use crate::host_link::ShellEvent;
use crate::root::RootView;
use gpui::AppContext as _;
use serde_json::json;

fn readings() -> Vec<Reading> {
    LOCAL.with_borrow(|s| s.as_ref().unwrap().series.book.report())
}

#[test]
fn a_panel_hide_or_interruption_discards_the_whole_switch() {
    install();
    for stop in 0..8 {
        chat::visible(true);
        let at = Instant::now();
        chat::selected(1, Some(at));
        match stop {
            0 => {
                chat::visible(false);
                chat::visible(true);
            }
            1 => {
                visibility(|p| p.hidden = true);
                visibility(|p| p.hidden = false);
            }
            2 => {
                submitted(Occluded);
                submitted(Queued(0));
            }
            3 => {
                visibility(|p| p.asleep = true);
                visibility(|p| p.asleep = false);
            }
            4 => LOCAL.with_borrow_mut(|s| {
                let c = s.as_mut().unwrap().chat.as_mut().unwrap();
                c.interval = c.interval.wrapping_sub(1);
            }),
            5 => chat::selected(2, None),
            6 => chat::confirmed(None, at),
            _ => chat::confirmed(Some(1), at + std::time::Duration::from_millis(1)),
        }
        chat::confirmed(Some(1), at);
        assert!(readings().is_empty(), "case {stop}");
    }
    LOCAL.take();
}

#[gpui::test]
fn a_page_receipt_counts_once_and_never_as_a_frame(cx: &mut gpui::TestAppContext) {
    let _guard = view_resolution::serial_test();
    let owner = webview_owner::key(VIEW);
    webview_state::bind(VIEW, "test");
    webview_page::publish(&owner, "host-1", vec![]);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    install();
    chat::visible(true);
    let event = |id: &str, choice: u64, rows: bool| {
        let envelope = json!({
            "owner":owner, "page":webview_page::document_of(&owner),
            "document":webview_state::document(VIEW)
        });
        let shown = json!({"session":id,"choice":choice,"tab":"private-tab","rows":rows});
        ShellEvent::ChatBound(Confirmation::from_page(VIEW, &envelope, &shown).unwrap())
    };
    root.update(cx, |root, cx| {
        let row = |id: &str| {
            json!({
                "id":id,"name":id,"projectId":"p","open":true,"createdAt":1,"lastOpened":1
            })
        };
        root.apply(
            ShellEvent::Sessions(json!({
                "projects":[],"sessions":[row("a"),row("b")],"activeSessionId":"a"
            })),
            cx,
        );
        // The initial snapshot has already appeared before the first click.
        root.chat_cover = None;
        root.cover_target = None;
        let pick = |id: &str| ShellEvent::ActivateSession(id.into());
        root.apply(pick("b"), cx);
        let n = 1;
        assert!(LOCAL.with_borrow(|s| s.as_ref().unwrap().chat.is_some()));
        submitted(Queued(99));
        root.apply(event("a", n, true), cx);
        root.apply(event("b", n - 1, true), cx);
        assert!(readings().is_empty());
        root.apply(event("b", n, true), cx);
        root.apply(event("b", n, true), cx);
        let result = readings();
        assert_eq!(result.len(), 1);
        assert_eq!(
            (result[0].kind, result[0].count, result[0].gap),
            (Action::ChatReady, 1, None)
        );
        assert!(
            root.session_select
                .settled(n, Some(Some("b".into())))
                .is_none()
        );
        root.apply(pick("b"), cx);
        assert!(LOCAL.with_borrow(|s| s.as_ref().unwrap().chat.is_none()));
        root.apply(pick("a"), cx);
        let latest = n + 2;
        root.apply(event("a", latest, true), cx);
        assert_eq!(readings()[0].count, 1, "overlapping click");
        assert!(
            root.session_select
                .settled(latest, Some(Some("a".into())))
                .is_none()
        );
        root.apply(pick("b"), cx);
        root.apply(event("b", latest + 1, false), cx);
        assert_eq!(readings()[0].count, 1, "page without usable rows");
        assert!(
            root.chat_cover.unwrap().1.is_some(),
            "receipt still lifted the cover"
        );
        let bytes =
            LOCAL.with_borrow(|s| serde_json::to_string(&s.as_ref().unwrap().series.book).unwrap());
        assert!(!bytes.contains("private-tab") && bytes.contains("ChatReady"));
    });
    LOCAL.take();
    webview_page::forget(&owner);
    webview_state::forget(VIEW);
}
