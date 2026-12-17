//! Ревизия HTML принадлежит id, даже когда панель скрыта или ещё не выбрана.

use crate::host::webview_documents::{html_rev, stage_html, stored_html};
use crate::state::model::RootView;
use gpui::{AppContext as _, Context, Entity, IntoElement, Render, TestAppContext};

struct Fixture(Entity<RootView>);
impl Render for Fixture {
    fn render(&mut self, _window: &mut gpui::Window, _cx: &mut Context<Self>) -> impl IntoElement {
        gpui::div()
    }
}

#[gpui::test]
fn host_audit_hidden_html_keeps_latest_revision(cx: &mut TestAppContext) {
    let (tx, _rx) = smol::channel::unbounded();
    let (fixture, visual) =
        cx.add_window_view(|_, cx| Fixture(cx.new(|cx| RootView::initial_state(tx, cx))));
    visual.update(|window, cx| {
        let root = fixture.read(cx).0.clone();
        root.update(cx, |root, cx| {
            for id in ["host-audit-hidden", "host-audit-unselected"] {
                stage_html(id, "old revision".into());
                let old = html_rev(id).unwrap();
                root.pending_html
                    .insert(id.into(), "latest revision".into());
                root.frame_webviews(window, cx);
                assert!(
                    stored_html(id).unwrap().ends_with("latest revision"),
                    "{id}"
                );
                assert_eq!(html_rev(id), Some(old + 1));
                root.pending_html
                    .insert(id.into(), "latest revision".into());
                root.frame_webviews(window, cx);
                assert_eq!(
                    html_rev(id),
                    Some(old + 1),
                    "same HTML must not reload the document"
                );
                root.pending_html
                    .insert(id.into(), "queued obsolete HTML".into());
                root.webviews_alive.insert(id.into());
                root.view_resolve_tries.insert(id.into(), 45);
                root.apply(
                    crate::host_link::ShellEvent::Term(crate::events::TermEvent::WebviewForgotten(
                        id.into(),
                    )),
                    cx,
                );
                root.frame_webviews(window, cx);
                assert!(stored_html(id).is_none());
                assert!(!root.webviews_alive.contains(id));
                assert!(!root.view_resolve_tries.contains_key(id));
            }
        });
    });
    crate::host::webview_html::verify_cache_revisions();
}
