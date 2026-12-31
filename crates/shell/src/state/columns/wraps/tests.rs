use super::*;
use gpui::{Entity, Render, TestAppContext, Window, size};

struct Row(Entity<RootView>);

impl Render for Row {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let width = f32::from(window.viewport_size().width);
        self.0.update(cx, |root, cx| {
            root.layout = kamin_model::LayoutSnapshot::default();
            root.main_viewport.0 = width;
            root.right_fits(width);
            root.want_slot(crate::activity::PanelSlot::RightTop);
            let before = root.layout.clone();
            let (side, right) = root.panel_widths();
            let side = crate::ui::titlebar::sidebar_width(width, side);
            let cards = ["chat", "files", "tools"].map(|name| {
                div()
                    .size_full()
                    .debug_selector(move || name.into())
                    .into_any_element()
            });
            let columns = root.column_wraps(cx, cards, [side, 460., right], false);
            let body = root.body_row(
                kamin_theme::ThemeKind::Dark.palette(),
                columns,
                false,
                false,
                false,
            );
            assert_eq!(root.layout, before);
            div()
                .flex()
                .size_full()
                .child(div().flex_shrink_0().w(px(m::LEFT_RAIL_WIDTH + side)))
                .child(
                    div()
                        .flex_1()
                        .min_w(px(0.))
                        .h_full()
                        .flex()
                        .flex_col()
                        .child(body),
                )
        })
    }
}

#[gpui::test]
fn both_rails_fit_with_all_columns_at_the_minimum_window(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (tx, _rx) = smol::channel::unbounded();
    let (_, view) = cx.add_window_view(|_, cx| Row(cx.new(|cx| RootView::initial_state(tx, cx))));
    for scale in [1., 1.25, 1.5] {
        let width = 800. / scale;
        view.simulate_resize(size(px(width), px(600. / scale)));
        view.update(|window, cx| window.draw(cx).clear(cx));
        let mut edge = m::LEFT_RAIL_WIDTH + m::SIDEBAR_MIN_WIDTH;
        for name in ["chat", "files", "tools", "right-rail"] {
            let bounds = view.debug_bounds(name).unwrap();
            assert!(
                f32::from(bounds.origin.x) >= edge - 1.,
                "{name}: {bounds:?}"
            );
            assert!(
                f32::from(bounds.size.width) >= m::RIGHT_RAIL_WIDTH - 1.,
                "{name}: {bounds:?}"
            );
            edge = f32::from(bounds.right());
        }
        assert!((edge - width).abs() < 1., "rail ends at {edge} of {width}");
    }
}
