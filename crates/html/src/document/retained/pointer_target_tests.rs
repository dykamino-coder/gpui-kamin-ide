//! The element under the pointer (`Document::sync_pointer`): a box names
//! itself by its hitbox, an inline box by the hitboxes of its line fragments
//! (`text::paragraph::element::pointer_targets`), and the frontmost named one
//! is hovered — not the block of its line, not a box beside it.

use super::tests::{View, frame, open};
use gpui::{Modifiers, TestAppContext, VisualTestContext, point, px};

const STYLE: &str = "<!doctype html><style>body{margin:0;line-height:20px} p{margin:0} \
    a:hover{color:red} .h{display:inline-block;width:200px} .h:hover{background:green} \
    .item{padding:2px;border:1px solid #333}</style>";

/// The local name of the hovered element after the pointer moves to (x, y).
fn hovered_at(view: &gpui::Entity<View>, vcx: &mut VisualTestContext, x: f32, y: f32) -> String {
    vcx.simulate_mouse_move(point(px(x), px(y)), None, Modifiers::default());
    frame(vcx);
    vcx.update(|_, cx| {
        let held = view
            .read(cx)
            .doc
            .state
            .values
            .element_states
            .hovered
            .borrow()
            .clone();
        match held.and_then(|w| w.upgrade()).as_ref().map(|n| &n.data) {
            Some(markup5ever_rcdom::NodeData::Element { name, .. }) => name.local.to_string(),
            _ => "none".into(),
        }
    })
}

/// A link inside a line is hovered over its text, its paragraph beside it.
#[gpui::test]
fn the_pointer_over_an_inline_link_hovers_the_link(cx: &mut TestAppContext) {
    let (view, vcx) = open(cx, &format!("{STYLE}<p><a href=#>a link</a></p>"));
    frame(vcx);
    assert_eq!(hovered_at(&view, vcx, 3., 10.), "a", "over the link text");
    assert_eq!(hovered_at(&view, vcx, 390., 10.), "p", "beside the link");
}

/// Every line fragment of a wrapped inline box names the box.
#[gpui::test]
fn each_line_fragment_of_an_inline_box_hovers_it(cx: &mut TestAppContext) {
    let words = "word ".repeat(40);
    let (view, vcx) = open(cx, &format!("{STYLE}<p><a href=#>{words}</a></p>"));
    frame(vcx);
    assert_eq!(hovered_at(&view, vcx, 3., 10.), "a", "the first line");
    assert_eq!(hovered_at(&view, vcx, 3., 30.), "a", "the second line");
}

/// An inline-block inside a bordered block is hovered over its box, the
/// block over its padding.
#[gpui::test]
fn the_pointer_over_an_inline_block_hovers_it(cx: &mut TestAppContext) {
    let item = "<div class=item><b class=h>hover</b> <span>item</span></div>";
    let (view, vcx) = open(cx, &format!("{STYLE}<p>top</p>{item}{item}"));
    frame(vcx);
    // Item i lies at y 20 + 26 i to 46 + 26 i, its inline-block 3 px in.
    assert_eq!(hovered_at(&view, vcx, 10., 33.), "b", "the first box");
    assert_eq!(hovered_at(&view, vcx, 10., 59.), "b", "the second box");
    assert_eq!(hovered_at(&view, vcx, 10., 47.), "div", "the padding");
}
