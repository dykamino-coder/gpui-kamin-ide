//! Layout contract between tools on the wallpaper and framed panels.

use super::*;
use gpui::{Context, Render, TestAppContext, Window};

struct Levels;
impl Render for Levels {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        crate::ui::focus_ring::begin_frame(window, cx);
        let p = kamin_theme::current_palette();
        let glass = kamin_theme::current_on_glass();
        let (tx, _) = smol::channel::unbounded();
        let head = |p, id: &'static str| {
            crate::ui::pane::head(p)
                .debug_selector(move || id.into())
                .into_any_element()
        };
        div()
            .flex()
            .w(px(720.))
            .h(px(837.))
            .child(sidebar(290., head(glass, "side-head"), &tx, glass))
            .child(
                div()
                    .flex_1()
                    .h_full()
                    .flex()
                    .flex_col()
                    .child(
                        div()
                            .h(px(m::TITLEBAR_HEIGHT))
                            .debug_selector(|| "top".into()),
                    )
                    .child(
                        div()
                            .flex_1()
                            .my(px(m::gap()))
                            .debug_selector(|| "panel".into())
                            .child(crate::ui::card::card(p, head(p, "panel-head"))),
                    )
                    .child(
                        div()
                            .h(px(m::status_height()))
                            .debug_selector(|| "status".into()),
                    ),
            )
    }
}

#[gpui::test]
fn tools_and_panels_share_device_edges(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (_, cx) = cx.add_window_view(|_, _| Levels);
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let mut bounds = |id: &'static str| cx.debug_bounds(id).unwrap_or_else(|| panic!("{id}"));
    let side = bounds("side-body");
    let panel = bounds("panel");
    for scale in [1., 1.25, 1.5] {
        let device = |v: gpui::Pixels| (f32::from(v) * scale).round() as i32;
        assert_eq!(device(side.top()), device(panel.top()));
        assert_eq!(
            device(side.top() - px(m::gap())),
            device(bounds("top").bottom())
        );
        let style = bounds("side-style");
        let foot = bounds("side-foot");
        assert_eq!(device(foot.top() + px(8.)), device(style.top()));
        assert_eq!(device(style.size.height), device(px(40.)));
        assert_eq!(device(style.bottom() + px(10.)), device(foot.bottom()));
        assert_eq!(device(foot.bottom()), device(bounds("status").bottom()));
        let a = bounds("side-head");
        let b = bounds("panel-head");
        assert_eq!(device(a.top()), device(b.top()));
        assert_eq!(device(a.center().y), device(b.center().y));
        assert_eq!(device(a.bottom()), device(b.bottom()));
    }
}
