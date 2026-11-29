//! Tests of `layout::positioned::containing_block::metrics::layout` that build a kamin-html document or render.

use super::*;
use crate::layout::positioned::containing_block::LayerScope;
use gpui::{AvailableSpace, IntoElement, div, px, size};
use std::cell::Cell;

#[gpui::test]
fn deferred_multicol_keeps_the_fixed_destination_beyond_an_absolute_cb(
    cx: &mut gpui::TestAppContext,
) {
    let cx = cx.add_empty_window();
    cx.draw(
        gpui::point(px(0.), px(0.)),
        size(px(400.), px(400.)),
        |window, app| {
            let mut kid = crate::layout::table::anon::anon_element("div", Vec::new());
            kid.style.used_mut().reset_positioned.position =
                Some(crate::style::computed::Position::Absolute);
            let opts = RenderOpts {
                viewport: (400., 400.),
                normal_line_height: 1.2,
                text: Default::default(),
                cx: crate::render::child_builder::bound_cx(),
                frag: Default::default(),
            };
            let state = opts.cx.position.state.clone();
            let transform = LayerScope::cb(&state, true, None);
            let absolute = LayerScope::cb(&state, false, None);
            let built = Rc::new(Cell::new(false));
            let observed = built.clone();
            let mut deferred = defer(
                vec![Node::Element(kid)],
                opts.root_style(),
                Some(100.),
                None,
                opts,
                move |opts| {
                    assert!(opts.cx.position.state.can_defer(true, 0, false));
                    observed.set(true);
                    div().into_any_element()
                },
            );
            assert!(!built.get());
            let _absolute_host = absolute.finish();
            let _transform_host = transform.finish();
            assert!(!state.cb_active(true));
            deferred.layout_as_root(
                size(
                    AvailableSpace::Definite(px(100.)),
                    AvailableSpace::MaxContent,
                ),
                window,
                app,
            );
            assert!(built.get());
            div()
        },
    );
}
