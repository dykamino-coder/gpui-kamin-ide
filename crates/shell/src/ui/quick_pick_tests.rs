//! The list of a Quick Pick in a real window: only the rows on screen are built.

use super::{QuickPickState, quick_pick};
use crate::ui::focus_ring;
use gpui::{Context, IntoElement, Render, TestAppContext, VisualTestContext, div, prelude::*, px};
use serde_json::json;

struct Fixture {
    pick: QuickPickState,
    typed: &'static str,
    reveal: crate::ui::row_reveal::RowReveal,
}

impl Render for Fixture {
    fn render(&mut self, _: &mut gpui::Window, cx: &mut Context<Self>) -> impl IntoElement {
        let (tx, _) = smol::channel::unbounded();
        let p = kamin_theme::ThemeKind::Dark.palette();
        let root = div()
            .size_full()
            .font(crate::state::consts::ui_font())
            .line_height(gpui::relative(1.169));
        root.child(quick_pick(
            cx.entity(),
            &self.pick,
            None,
            true,
            self.typed,
            &self.reveal,
            900.,
            700.,
            1.,
            &tx,
            p,
        ))
    }
}

fn open(
    items: &serde_json::Value,
    cx: &mut TestAppContext,
) -> (gpui::Entity<Fixture>, VisualTestContext) {
    let pick = QuickPickState::from_request(1, items, &json!({}));
    let (view, cx) = cx.add_window_view(|_, _| Fixture {
        pick,
        typed: "",
        reveal: Default::default(),
    });
    cx.simulate_resize(gpui::size(px(900.), px(700.)));
    let mut cx = cx.clone();
    draw(&mut cx);
    (view, cx)
}

fn draw(cx: &mut VisualTestContext) {
    for _ in 0..2 {
        cx.update(|window, cx| {
            window.refresh();
            window.draw(cx).clear(cx);
        });
    }
}

fn built() -> Vec<String> {
    let mut ids = focus_ring::debug_state().2;
    ids.retain(|id| id.starts_with("qp-"));
    ids
}

#[gpui::test]
fn a_long_list_builds_the_visible_rows_and_the_keys_reach_the_last(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let items: Vec<_> = (0..20_000)
        .map(|i| json!({"label": format!("item {i}"), "description": "words"}))
        .collect();
    let (view, mut cx) = open(&json!(items), cx);
    let cx = &mut cx;
    assert!((10..=18).contains(&built().len()), "{:?}", built());
    assert!(built().contains(&"qp-0".to_string()));

    let mut act = |act: &dyn Fn(&mut Fixture)| {
        view.update(cx, |fixture, _| {
            act(fixture);
            fixture.reveal.request();
        });
        draw(cx);
        built()
    };
    let rows = act(&|f| f.pick.active = 19_999);
    assert!(
        rows.contains(&"qp-19999".to_string()) && rows.len() <= 18,
        "{rows:?}"
    );
    let rows = act(&|f| f.pick.active = 18_999);
    assert!(rows.contains(&"qp-18999".to_string()), "{rows:?}");
    // A new text starts from its first match.
    let rows = act(&|f| (f.pick.active, f.typed) = (0, "item 19"));
    assert!(
        rows.contains(&"qp-19".to_string()) && rows.len() <= 18,
        "{rows:?}"
    );
}
