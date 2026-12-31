//! The element under the pointer (`Document::sync_pointer`): a box names
//! itself by its hit entry, an inline box by the fragments of its lines
//! (`text::paragraph::element::pointer_targets`), and the frontmost one is
//! hovered — not the block of its line, not a box beside it.

mod stacks;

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

/// The local name of the element `doc` holds hovered.
fn held(doc: &crate::Document) -> String {
    let held = doc.state.values.element_states.hovered.borrow().clone();
    match held.and_then(|w| w.upgrade()).as_ref().map(|n| &n.data) {
        Some(markup5ever_rcdom::NodeData::Element { name, .. }) => name.local.to_string(),
        _ => "none".into(),
    }
}

/// A box nested in an inline box is hovered itself, not its ancestor
/// (the innermost box under the pointer is the target, selectors-4 §9.2).
#[gpui::test]
fn the_innermost_inline_box_is_hovered(cx: &mut TestAppContext) {
    let (view, vcx) = open(cx, &format!("{STYLE}<p><a href=#><b>bold</b> tail</a></p>"));
    frame(vcx);
    assert_eq!(hovered_at(&view, vcx, 3., 10.), "b", "over the nested box");
}

/// A box with `visibility: hidden` is no target (CSS 2.1 §11.2): the box
/// behind it is hovered; a visible box inside it is a target again.
#[gpui::test]
fn a_hidden_box_is_no_pointer_target(cx: &mut TestAppContext) {
    let hidden = "<section><div style='visibility:hidden;height:20px'>x</div>\
        <div style='visibility:hidden'><b style='visibility:visible;display:block'>v</b></div>\
        <p><span style='visibility:hidden'>hidden text</span></p></section>";
    let (view, vcx) = open(cx, &format!("{STYLE}{hidden}"));
    frame(vcx);
    assert_eq!(hovered_at(&view, vcx, 3., 10.), "section", "a hidden block");
    assert_eq!(hovered_at(&view, vcx, 3., 30.), "b", "a visible box inside");
    assert_eq!(hovered_at(&view, vcx, 3., 50.), "p", "a hidden inline box");
}

/// Two documents in one window: each takes the pointer only over its own
/// boxes, though their node keys are the same numbers.
struct Pair {
    a: crate::Document,
    b: crate::Document,
}

impl gpui::Render for Pair {
    fn render(
        &mut self,
        _: &mut gpui::Window,
        cx: &mut gpui::Context<Self>,
    ) -> impl gpui::IntoElement {
        use gpui::{IntoElement, ParentElement, Styled};
        let mut opts = crate::RenderOpts {
            text: gpui::TextStyle::default(),
            viewport: (200., 300.),
            normal_line_height: 1.31,
            cx: Default::default(),
            frag: Default::default(),
        };
        opts.cx.deferred.freeze_scrollbars = true;
        let side = |doc: &mut crate::Document| {
            doc.set_viewport((200., 300.)).unwrap();
            doc.render_viewport(&opts)
        };
        let (a, b) = (side(&mut self.a), side(&mut self.b));
        let a = crate::host::pointer::with_pointer(a, cx, |pair| &mut pair.a);
        let b = crate::host::pointer::with_pointer(b, cx, |pair| &mut pair.b);
        let half = |e: gpui::AnyElement| gpui::div().w(px(200.)).h(px(300.)).child(e);
        gpui::div()
            .flex()
            .child(half(a))
            .child(half(b))
            .into_element()
    }
}

#[gpui::test]
fn each_document_takes_the_pointer_over_its_own_boxes(cx: &mut TestAppContext) {
    let page = format!("{STYLE}<p><a href=#>a link</a></p>");
    let build = || crate::Document::builder(&page, "").build().unwrap();
    let (view, vcx) = cx.add_window_view(|_, _| Pair {
        a: build(),
        b: build(),
    });
    frame(vcx);
    vcx.simulate_mouse_move(point(px(203.), px(10.)), None, Modifiers::default());
    frame(vcx);
    let (a, b) = vcx.update(|_, cx| (held(&view.read(cx).a), held(&view.read(cx).b)));
    assert_eq!(a, "none", "the pointer is not over the first document");
    assert_eq!(b, "a", "the second document's link");
}
