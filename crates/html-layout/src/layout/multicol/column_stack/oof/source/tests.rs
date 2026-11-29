//! Прямой OOF начинает независимый поток без normal fragment владельца.

use super::*;
use crate::dom::Node;
use crate::layout::options::RenderOpts;
use gpui::{point, px, size};

#[gpui::test]
fn direct_oof_uses_native_static_anchor_and_keeps_empty_normal_plan(cx: &mut gpui::TestAppContext) {
    let cx = cx.add_empty_window();
    cx.draw(point(px(0.), px(0.)), size(px(400.), px(400.)), |window, app| {
        let tree = crate::document::parsed::parse(
            "<section style='position:relative;width:100px'><div style='height:15px'></div><aside style='position:absolute;left:7px;width:20px;height:30px'></aside></section>",
            "",
        );
        let mut opts = RenderOpts {
            viewport: (400., 400.),
            normal_line_height: 1.2,
            text: Default::default(),
            cx: crate::render::child_builder::bound_cx(),
            frag: Default::default(),
        };
        opts.cx.values.doc = crate::layout::cx::BuildDoc::of(tree.doc.clone());
        opts.cx.values.viewport = opts.viewport;
        crate::style::cascade::materialize::materialize(
            &tree, opts.root_style().style_rc(), opts.cx.vcx(),
        );
        let mut pending: Vec<_> = tree.iter().filter_map(|n| match n {
            Node::Element(e) => Some(e), _ => None,
        }).collect();
        let host = loop {
            let e = pending.pop().unwrap();
            if e.tag == "section" { break e; }
            pending.extend(e.children.iter().filter_map(|n| match n {
                Node::Element(e) => Some(e), _ => None,
            }));
        };
        let kids: Vec<_> = host.children.iter().filter_map(|n| match n {
            Node::Element(e) => Some(e.clone()), _ => None,
        }).collect();
        let geometry = crate::layout::positioned::containing_block::metrics::layout::collect(
            &kids, &crate::style::computed::BoxStyle::shared(host.style.used()), 100., &opts, window, app,
        );
        assert_eq!(geometry.flows.len(), 1);
        assert_eq!(geometry.flows[0].owner, 0);
        let expected = geometry.flows[0].metrics.normal_rect();
        let stack = ColumnStack::new(
            Vec::new(), 2, 0., Some(20.), None, None, None, Default::default(),
        ).with_oof(Some(geometry), Default::default());
        let normal = Plan::default();
        let (_, inputs) = stack.oof_inputs(&normal).unwrap();
        assert_eq!(inputs.len(), 1);
        assert_eq!(inputs[0].first, 0);
        assert_eq!(inputs[0].block_start, f32::from(expected.origin.y));
        assert_eq!(inputs[0].inline_start, 7.);
        assert!(normal.fragments.is_empty());
        gpui::div()
    });
}

#[gpui::test]
fn native_source_routes_only_a_stack_on_its_own_axis(cx: &mut gpui::TestAppContext) {
    let cx = cx.add_empty_window();
    cx.draw(point(px(0.), px(0.)), size(px(400.), px(400.)), |window, app| {
        let tree = crate::document::parsed::parse(
            "<section style='writing-mode:vertical-rl;direction:rtl;position:relative;height:100px'><aside style='position:absolute;width:20px;height:30px'></aside></section>",
            "",
        );
        let mut opts = RenderOpts {
            viewport: (400., 400.),
            normal_line_height: 1.2,
            text: Default::default(),
            cx: crate::render::child_builder::bound_cx(),
            frag: Default::default(),
        };
        opts.cx.values.doc = crate::layout::cx::BuildDoc::of(tree.doc.clone());
        opts.cx.values.viewport = opts.viewport;
        crate::style::cascade::materialize::materialize(
            &tree, opts.root_style().style_rc(), opts.cx.vcx(),
        );
        let mut pending: Vec<_> = tree.iter().filter_map(|n| match n {
            Node::Element(e) => Some(e), _ => None,
        }).collect();
        let host = loop {
            let e = pending.pop().unwrap();
            if e.tag == "section" { break e; }
            pending.extend(e.children.iter().filter_map(|n| match n {
                Node::Element(e) => Some(e), _ => None,
            }));
        };
        let kids: Vec<_> = host.children.iter().filter_map(|n| match n {
            Node::Element(e) => Some(e.clone()), _ => None,
        }).collect();
        let geometry = crate::layout::positioned::containing_block::metrics::layout::collect(
            &kids, &crate::style::computed::BoxStyle::shared(host.style.used()), 100., &opts, window, app,
        );
        // The vertical `direction: rtl` columns run on the horizontal stack axis.
        assert!(geometry.native_along(true).is_some());
        assert!(geometry.native_along(false).is_none());
        gpui::div()
    });
}

#[gpui::test]
fn box_laid_out_outside_the_multicol_is_left_to_its_own_instance(cx: &mut gpui::TestAppContext) {
    let cx = cx.add_empty_window();
    cx.draw(point(px(0.), px(0.)), size(px(400.), px(400.)), |window, app| {
        let geometry = section_snapshot(
            "<section style='columns:2;height:100px'><div style='position:relative'><aside style='position:absolute'><b style='display:block;position:fixed;width:20px;height:30px'></b></aside></div></section>",
            window, app,
        );
        // The absolute root continues natively; the fixed box, laid out by the
        // viewport, is no flow of the source and its instance there never paints.
        assert_eq!(geometry.flows.len(), 1);
        assert!(geometry.flows[0].native);
        assert_eq!(geometry.elsewhere.len(), 1);
        assert!(geometry.native_oof().is_some());
        gpui::div()
    });
}

/// The source snapshot of the `<section>` columns in `html`.
fn section_snapshot(
    html: &str,
    window: &mut gpui::Window,
    app: &mut gpui::App,
) -> std::rc::Rc<crate::layout::positioned::containing_block::metrics::Snapshot> {
    let tree = crate::document::parsed::parse(html, "");
    let mut opts = RenderOpts {
        viewport: (400., 400.),
        normal_line_height: 1.2,
        text: Default::default(),
        cx: crate::render::child_builder::bound_cx(),
        frag: Default::default(),
    };
    opts.cx.values.doc = crate::layout::cx::BuildDoc::of(tree.doc.clone());
    opts.cx.values.viewport = opts.viewport;
    crate::style::cascade::materialize::materialize(
        &tree,
        opts.root_style().style_rc(),
        opts.cx.vcx(),
    );
    let mut pending: Vec<_> = tree
        .iter()
        .filter_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .collect();
    let host = loop {
        let e = pending.pop().unwrap();
        if e.tag == "section" {
            break e;
        }
        pending.extend(e.children.iter().filter_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        }));
    };
    let kids: Vec<_> = host
        .children
        .iter()
        .filter_map(|n| match n {
            Node::Element(e) => Some(e.clone()),
            _ => None,
        })
        .collect();
    let mut parent = crate::style::computed::BoxStyle::shared(host.style.used());
    parent.self_node = host.node_id;
    crate::layout::positioned::containing_block::metrics::layout::collect(
        &kids, &parent, 100., &opts, window, app,
    )
}

#[gpui::test]
fn float_only_columns_build_no_source_layout(cx: &mut gpui::TestAppContext) {
    let cx = cx.add_empty_window();
    cx.draw(point(px(0.), px(0.)), size(px(400.), px(400.)), |window, app| {
        let geometry = section_snapshot(
            "<section style='columns:2;height:100px'><div style='float:left;width:20px;height:30px'></div><p>text</p></section>",
            window, app,
        );
        // A float continues in its owner's flow: no source, no recorded boxes.
        assert!(geometry.native.is_none() && geometry.normal.is_empty());
        assert!(geometry.flows.is_empty() && geometry.positioned.is_empty());
        gpui::div()
    });
}

#[gpui::test]
fn anchor_positioned_box_is_settled_at_its_anchor_before_the_snapshot(
    cx: &mut gpui::TestAppContext,
) {
    let cx = cx.add_empty_window();
    cx.draw(point(px(0.), px(0.)), size(px(400.), px(400.)), |window, app| {
        let geometry = section_snapshot(
            "<section style='columns:2;height:100px;position:relative'><div style='height:50px'></div><div style='anchor-name:--a;height:150px'></div><aside style='position:absolute;position-anchor:--a;top:anchor(top);width:20px;height:300px'></aside></section>",
            window, app,
        );
        // The source places the box at its anchor, 50px down, and continues it.
        assert!(!geometry.flows.is_empty() && geometry.flows.iter().all(|f| f.native));
        let rect = geometry.flows[0].metrics.normal_rect();
        assert_eq!(f32::from(rect.origin.y), 50.);
        gpui::div()
    });
}

#[gpui::test]
fn anchored_box_whose_anchor_is_outside_the_source_stays_with_its_copies(
    cx: &mut gpui::TestAppContext,
) {
    let cx = cx.add_empty_window();
    cx.draw(point(px(0.), px(0.)), size(px(400.), px(400.)), |window, app| {
        let geometry = section_snapshot(
            "<div style='anchor-name:--a;height:10px'></div><section style='columns:2;height:100px;position:relative'><aside style='position:absolute;position-anchor:--a;top:anchor(bottom);width:20px;height:300px'></aside></section>",
            window, app,
        );
        // The settling pass finds no anchor in the source: the copies place it.
        assert!(!geometry.flows.is_empty() && geometry.flows.iter().all(|f| !f.native));
        assert!(geometry.native_oof().is_none());
        gpui::div()
    });
}
