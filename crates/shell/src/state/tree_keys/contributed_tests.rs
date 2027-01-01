//! A long tree of an extension in a real window with the root key map.

use crate::events::TreeEvent;
use crate::host_link::ShellEvent;
use crate::state::model::RootView;
use crate::ui::contributed_tree::TreeNodeDto;
use crate::ui::focus_ring;
use gpui::{
    Context, Entity, IntoElement, Keystroke, Render, TestAppContext, VisualTestContext, Window,
    div, point, prelude::*, px, size,
};

const NODES: usize = 20_000;
struct Panel(Entity<RootView>);

impl Render for Panel {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        focus_ring::begin_frame(window, cx);
        self.0.update(cx, |view, cx| {
            let dyn_view = crate::activity::DynView {
                id: "v:1".into(),
                name: "Tree".into(),
                webview: false,
                own_head: false,
            };
            let tree = view.contributed_tree_section(&dyn_view, view.theme.palette());
            let content = div()
                .size_full()
                .track_focus(&view.focus_handle)
                .key_context(view.keys_go_to())
                .child(tree);
            view.bind_actions(content, cx)
        })
    }
}

fn draw(cx: &mut VisualTestContext) {
    for _ in 0..2 {
        cx.update(|window, cx| {
            window.refresh();
            window.draw(cx).clear(cx);
        });
    }
}

fn press(key: &'static str, cx: &mut VisualTestContext) {
    cx.update(|window, cx| window.dispatch_keystroke(Keystroke::parse(key).unwrap(), cx));
}

/// The nodes that are elements now.
fn built() -> Vec<String> {
    let mut ids = focus_ring::debug_state().2;
    ids.retain(|id| id.starts_with("ctrow:"));
    ids
}

fn focused(cx: &mut VisualTestContext) -> Option<String> {
    cx.update(|window, cx| focus_ring::focused_now(window, cx))
}

fn node(i: usize) -> String {
    format!("ctrow:v:1:n{i}")
}

#[gpui::test]
fn a_long_tree_builds_the_visible_rows_and_the_keys_reach_every_node(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (panel, cx) =
        cx.add_window_view(|_, cx| Panel(cx.new(|cx| RootView::initial_state(tx, cx))));
    let root = panel.read_with(cx, |panel, _| panel.0.clone());
    root.update_in(cx, |view, window, cx| {
        crate::state::frame::focus::own_keys(&view.focus_handle, window, cx);
        let tree = view.trees.entry("v:1".into()).or_default();
        // The host is not asked in a test.
        tree.root_requested = true;
        let nodes = (0..NODES)
            .map(|i| serde_json::json!({"handle": format!("n{i}"), "label": format!("node {i}")}))
            .filter_map(|node| TreeNodeDto::from_value(&node));
        tree.set_level(String::new(), nodes.collect());
    });
    cx.simulate_resize(size(px(300.), px(220.)));
    draw(cx);
    assert!((7..=10).contains(&built().len()), "{:?}", built());

    cx.simulate_click(point(px(60.), px(15.)), Default::default());
    assert_eq!(focused(cx), Some(node(0)));
    assert!(!cx.update(|window, _| window.focus_visible()));
    // Two presses between frames are two steps.
    press("down", cx);
    press("down", cx);
    assert_eq!(focused(cx), Some(node(2)));
    assert!(cx.update(|window, _| window.focus_visible()));

    press("end", cx);
    draw(cx);
    assert_eq!(focused(cx), Some(node(NODES - 1)));
    assert!(built().contains(&node(NODES - 1)));
    assert!(built().len() <= 12, "{:?}", built());

    // The focused row left the screen with the wheel; the keys go on from it.
    root.update(cx, |view, _| {
        let handle = &view.trees["v:1"].scroll.0;
        handle
            .borrow()
            .base_handle
            .set_offset(point(px(0.), px(0.)));
    });
    draw(cx);
    assert!(built().contains(&node(0)));
    press("up", cx);
    draw(cx);
    assert_eq!(focused(cx), Some(node(NODES - 2)));
    assert!(built().contains(&node(NODES - 2)));

    // Enter selects the node far from the start, as a click does.
    while rx.try_recv().is_ok() {}
    press("enter", cx);
    cx.simulate_event(gpui::KeyUpEvent {
        keystroke: Keystroke::parse("enter").unwrap(),
    });
    let clicked = std::iter::from_fn(|| rx.try_recv().ok()).find_map(|event| match event {
        ShellEvent::Tree(TreeEvent::TreeClick { handle, .. }) => Some(handle),
        _ => None,
    });
    assert_eq!(clicked, Some(format!("n{}", NODES - 2)));

    root.update(cx, |view, _| {
        let tree = view.trees.get_mut("v:1").unwrap();
        tree.reveal("n10000".into());
    });
    draw(cx);
    assert!(built().contains(&node(10_000)), "{:?}", built());
}
