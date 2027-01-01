use crate::activity::{DynTool, DynView, PanelSlot};
use crate::root::RootView;
use crate::web::availability::unavailable_in_test;
use crate::web::{Outcome, Unavailable};
use gpui::{AppContext as _, Context, Entity, IntoElement, Render, TestAppContext, Window};

#[test]
fn a_chat_wait_never_obscures_the_panel_wait_or_its_retry() {
    use super::{CoverFrame::*, can_cover_chat};
    use crate::host::webview_documents::CHAT_VIEW_ID as CHAT;
    for panel in [Quiet, Shown, Failed] {
        assert!(!can_cover_chat(CHAT, true, panel));
    }
    assert!(!can_cover_chat(CHAT, false, Hidden));
    assert!(!can_cover_chat("tools", true, Hidden));
    assert!(can_cover_chat(CHAT, true, Hidden));
}

struct Panel(Entity<RootView>);
impl Render for Panel {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let view = DynView {
            id: "test.webless".into(),
            name: "Chat".into(),
            webview: true,
            own_head: true,
        };
        self.0.update(cx, |root, cx| {
            root.contributed_webview_section(&view, &kamin_theme::DARK, true, cx)
        })
    }
}

/// The dots and later "This panel didn't start" lay over the card that says the
/// window before is still closing.
#[gpui::test]
fn a_program_without_pages_says_why_and_waits_for_none(cx: &mut TestAppContext) {
    unavailable_in_test(Some(Unavailable {
        outcome: Outcome::ProfileBusy(21),
        profile_free: false,
    }));
    let (tx, _rx) = smol::channel::unbounded();
    let (panel, visual) =
        cx.add_window_view(|_, cx| Panel(cx.new(|cx| RootView::initial_state(tx, cx))));
    visual.run_until_parked();
    visual.update(|_, cx| {
        panel.read(cx).0.clone().update(cx, |root, _| {
            assert!(root.webview_cover.is_empty(), "no wait is counted");
            assert!(root.view_resolve_tries.is_empty(), "no page is asked for");
        });
    });
    unavailable_in_test(None);
}

/// The small sign, then an empty panel, then the large one: each was a wait of its own.
#[gpui::test]
fn a_panel_that_waited_for_its_extension_goes_on_with_the_same_wait(cx: &mut TestAppContext) {
    const TOOL: &str = "late-extension";
    let (tx, _rx) = smol::channel::unbounded();
    let (panel, visual) =
        cx.add_window_view(|_, cx| Panel(cx.new(|cx| RootView::initial_state(tx, cx))));
    visual.update(|window, cx| {
        let root = panel.read(cx).0.clone();
        root.update(cx, |root, cx| {
            let p = kamin_theme::current_palette();
            let slot = PanelSlot::Sidebar;
            root.activity.pin(slot, TOOL);
            root.activity.set_active(slot, TOOL);
            root.tool_body(slot, p, window, cx);
            let tool = DynTool {
                id: TOOL.into(),
                label: "Late".into(),
                icon: "tools".into(),
                location: "auxiliarybar".into(),
                views: vec![DynView {
                    id: TOOL.into(),
                    name: "Late".into(),
                    webview: true,
                    own_head: false,
                }],
            };
            crate::activity::dyn_tools::dyn_tools()
                .lock()
                .unwrap()
                .push(tool);
            root.tool_body(slot, p, window, cx);
            crate::activity::dyn_tools::dyn_tools()
                .lock()
                .unwrap()
                .retain(|tool| tool.id != TOOL);
            let owner = crate::host::webview_owner::key(TOOL);
            let since = root.webview_cover[&owner].waits_since();
            assert_eq!(since, Some(crate::host_link::t0()));
            assert!(root.awaited_tools.is_empty(), "another opening waits anew");
        });
    });
}
