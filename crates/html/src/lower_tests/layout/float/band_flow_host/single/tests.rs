//! Tests of `layout::float::band_flow_host::single` that build a kamin-html document or render.

use super::*;
use crate::hooks::{IntoHooked, Wrap};
use std::{cell::Cell, rc::Rc};

struct Capture {
    child: AnyElement,
    bounds: Rc<Cell<Option<gpui::Bounds<gpui::Pixels>>>>,
}

impl Wrap for Capture {
    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }

    fn prepaint(
        &mut self,
        bounds: gpui::Bounds<gpui::Pixels>,
        window: &mut gpui::Window,
        cx: &mut gpui::App,
    ) {
        self.bounds.set(Some(bounds));
        self.child.prepaint(window, cx);
    }
}

#[gpui::test]
fn isolated_float_uses_its_physical_side_without_shrinking(cx: &mut gpui::TestAppContext) {
    for (side, expected_x) in [(-1, 0.), (1, 80.)] {
        let bounds = Rc::new(Cell::new(None));
        let child = Capture {
            child: gpui::div()
                .w(px(20.))
                .h(px(30.))
                .flex_shrink_0()
                .into_any_element(),
            bounds: bounds.clone(),
        };
        cx.add_empty_window().draw(
            gpui::point(px(0.), px(0.)),
            gpui::size(px(100.), px(100.)),
            |_, _| frame(side, child.hooked()).w(px(100.)).h(px(0.)),
        );
        assert_eq!(
            bounds.get().expect("float reached prepaint"),
            gpui::Bounds::new(
                gpui::point(px(expected_x), px(0.)),
                gpui::size(px(20.), px(30.)),
            ),
            "float side {side}",
        );
    }
}

#[gpui::test]
fn isolated_floating_table_keeps_its_border_spacing(cx: &mut gpui::TestAppContext) {
    let document = crate::Document::builder(
        "<table style='float:left;border-spacing:7px 9px'><tr>\
         <td style='width:20px;height:30px;padding:0'></td></tr></table>",
        "",
    )
    .build()
    .unwrap();
    let mut pending: Vec<_> = document.nodes().iter().collect();
    let source = loop {
        let Node::Element(node) = pending.pop().expect("table in document") else {
            continue;
        };
        if node.tag == "table" {
            break node;
        }
        pending.extend(node.children.iter());
    };
    let mut copy = source.clone();
    copy.style.used_mut().reset_box_layout.float = None;
    copy.style.used_mut().reset_context.floated_box = true;
    let opts = RenderOpts {
        text: gpui::TextStyle::default(),
        viewport: (100., 100.),
        normal_line_height: 1.31,
        cx: crate::render::child_builder::bound_cx(),
        frag: Default::default(),
    };
    let bounds = Rc::new(Cell::new(None));
    let child = Capture {
        child: super::super::float_box::float_box(&copy, source, 100., &BoxStyle::default(), &opts),
        bounds: bounds.clone(),
    };
    cx.add_empty_window().draw(
        gpui::point(px(0.), px(0.)),
        gpui::size(px(100.), px(100.)),
        |_, _| frame(-1, child.hooked()).w(px(100.)).h(px(0.)),
    );
    assert_eq!(
        bounds.get().expect("table reached prepaint").size.width,
        px(34.),
    );
}
