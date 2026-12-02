//! An out-of-flow node is at the static position of its in-flow source right after layout.
use crate::{self as gpui, point, px, size};
use gpui::{AvailableSpace, Edges, StaticAxis, StaticEdge, StaticSource, Style};

fn column(padding: f32) -> Style {
    Style {
        display: gpui::Display::Flex,
        flex_direction: gpui::FlexDirection::Column,
        padding: Edges::all(px(padding).into()),
        ..Default::default()
    }
}

#[gpui::test]
fn out_of_flow_node_is_placed_at_its_source_in_layout(cx: &mut gpui::TestAppContext) {
    let cx = cx.add_empty_window();
    for scale in [1., 2.] {
        cx.simulate_scale_factor_change(scale);
        cx.draw(point(px(0.), px(0.)), size(px(400.), px(400.)), |window, app| {
            let spacer = window.request_layout(
                Style { size: size(gpui::Length::Auto, px(10.).into()), ..Default::default() },
                [],
                app,
            );
            let source = window.request_layout(
                Style { size: size(gpui::Length::Auto, px(0.).into()), ..Default::default() },
                [],
                app,
            );
            let flow = window.request_layout(column(6.), [spacer, source], app);
            let abs = window.request_layout(
                Style {
                    position: gpui::Position::Absolute,
                    size: size(px(30.).into(), px(8.).into()),
                    ..Default::default()
                },
                [],
                app,
            );
            window.set_layout_static_source(
                abs,
                Some(StaticSource {
                    source,
                    measured: None,
                    x: StaticAxis::point(1., StaticEdge::End),
                    y: StaticAxis::point(0., StaticEdge::Start),
                }),
            );
            let root = window.request_layout(
                Style { size: size(px(100.).into(), px(60.).into()), ..column(4.) },
                [flow, abs],
                app,
            );
            let available = size(AvailableSpace::Definite(px(100.)), AvailableSpace::Definite(px(60.)));
            window.compute_layout(root, available, app);
            // Source (10, 20), 80 wide: the box hangs from its end by its end edge, with no
            // paint-time move.
            assert_eq!(window.layout_bounds(abs).origin, point(px(60.), px(20.)));
            assert!(window.layout_static_source_applied(abs));
            gpui::div()
        });
    }
}
