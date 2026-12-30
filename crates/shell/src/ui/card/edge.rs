//! A single panel finishes the row in place of the right rail.

use super::*;

/// The body already supplies the other half of the left gap. The scrollbar
/// and the rail's square outer corners meet the same edge as both bars.
pub(crate) fn edge_panel(p: &'static Palette, content: AnyElement) -> AnyElement {
    let edges = Edges {
        right: px(0.),
        ..panel_lines()
    };
    div()
        .size_full()
        .min_w(px(0.))
        .min_h(px(0.))
        .overflow_hidden()
        .pl(px(m::gap() / 2.0))
        .child(framed(bar(p, Bar::Right), edges, content))
        .into_any_element()
}

/// A contributed page fills the same frame as a native one.
pub(crate) fn edge_view() -> Corners<Pixels> {
    let inner = px(m::panel_body_radius());
    Corners {
        top_left: inner,
        bottom_left: inner,
        ..Corners::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{Context, Render, TestAppContext, Window};

    struct Panel;

    impl Render for Panel {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            let body = div().size_full().debug_selector(|| "page".into());
            div()
                .w(px(659.))
                .h(px(401.))
                .debug_selector(|| "row".into())
                .pl(px(m::gap() / 2.0))
                .child(edge_panel(
                    kamin_theme::current_palette(),
                    body.into_any_element(),
                ))
        }
    }

    #[gpui::test]
    fn page_reaches_the_last_device_pixel(cx: &mut TestAppContext) {
        let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
        cx.update(crate::startup::configure);
        let (_, cx) = cx.add_window_view(|_, _| Panel);
        cx.update(|window, cx| window.draw(cx).clear(cx));
        let row = cx.debug_bounds("row").unwrap();
        let page = cx.debug_bounds("page").unwrap();
        assert_eq!(page.left(), row.left() + px(m::gap()) + LINE);
        assert_eq!(page.right(), row.right());
        assert_eq!(edge_view().top_right, px(0.));
        assert_eq!(edge_view().bottom_right, px(0.));
    }
}
