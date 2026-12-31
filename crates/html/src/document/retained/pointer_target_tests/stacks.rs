//! The pointer over boxes of one stacking context: a move hovers and a press
//! activates the box painted over the others at that place, in a frame just
//! built and in one the host keeps (CSS 2.1 Appendix E, the hit order is the
//! paint order in reverse).

use super::super::tests::{View, frame, open};
use crate::style::css::ElementState;
use gpui::{Modifiers, MouseButton, TestAppContext, VisualTestContext, point, px};
use markup5ever_rcdom::{Handle, NodeData};

/// The boxes `#a` and `#b` overlap at (30, 15).
const STYLE: &str = "<!doctype html><style>html,body{margin:0;background:#fff}\
     #a,#b{width:60px;height:30px} div:hover,span:hover{background:#0f0}\
     div:active,span:active{background:#ff0}</style>";

fn id(node: &Handle) -> String {
    let NodeData::Element { attrs, .. } = &node.data else {
        return String::new();
    };
    let attrs = attrs.borrow();
    let id = attrs.iter().find(|a| &*a.name.local == "id");
    id.map_or_else(String::new, |a| a.value.to_string())
}

/// The ids of the hovered element and of the active boxes.
fn met(view: &gpui::Entity<View>, cx: &mut VisualTestContext) -> (String, Vec<String>) {
    cx.update(|_, cx| {
        let states = &view.read(cx).doc.state.values.element_states;
        let hovered = states.hovered.borrow().as_ref().and_then(|n| n.upgrade());
        let active = states.with(ElementState::ACTIVE);
        let named = active.iter().map(id).filter(|id| !id.is_empty());
        (
            hovered.as_ref().map_or_else(String::new, id),
            named.collect(),
        )
    })
}

#[gpui::test]
fn hover_and_press_reach_the_box_painted_last(cx: &mut TestAppContext) {
    let pages = [
        // Levels against the order of the tree.
        "<div id=a style='position:relative;z-index:2'></div>\
         <div id=b style='position:relative;z-index:1;margin-top:-30px'></div>",
        // Contexts without a position, and a level of a masked grid.
        "<div id=b style='mask-image:linear-gradient(#000,#000)'></div>\
         <div id=a style='clip-path:inset(0);margin-top:-30px'></div>",
        "<div style='display:grid;position:relative;\
         mask-image:linear-gradient(#000,#000)'>\
         <div id=b style='position:absolute;inset:0;opacity:.9'></div>\
         <div id=a style='z-index:1'></div></div>",
        // A float with a level over the line beside it.
        "<div id=a style='float:left;position:relative'></div>\
         <div id=b style='float:left;margin-left:-60px'></div>",
        // A box that leaves a card laid out as pieces, under the next card.
        "<div style='width:300px;font-size:0'>\
         <div style='display:inline-block;position:relative;width:10%;height:30px'><a>\
         <span id=b style='position:absolute;left:0;top:0'></span></a></div>\
         <div style='display:inline-block;position:relative;width:20%;height:30px'><a>\
         <span id=a style='display:inline-block;margin-left:-10px'></span></a></div></div>",
    ];
    for body in pages {
        let (view, cx) = open(cx, &format!("{STYLE}{body}"));
        let at = point(px(30.), px(15.));
        let a = || "a".to_string();
        for round in ["built", "kept"] {
            cx.simulate_mouse_move(point(px(350.), px(250.)), None, Modifiers::default());
            frame(cx);
            assert_eq!(
                met(&view, cx),
                (String::new(), vec![]),
                "{round}, away: {body}"
            );
            cx.simulate_mouse_move(at, None, Modifiers::default());
            frame(cx);
            assert_eq!(met(&view, cx), (a(), vec![]), "{round}, hover: {body}");
            cx.simulate_mouse_down(at, MouseButton::Left, Modifiers::default());
            frame(cx);
            assert_eq!(met(&view, cx), (a(), vec![a()]), "{round}, press: {body}");
            cx.simulate_mouse_up(at, MouseButton::Left, Modifiers::default());
            frame(cx);
            assert_eq!(met(&view, cx), (a(), vec![]), "{round}, release: {body}");
        }
    }
}
