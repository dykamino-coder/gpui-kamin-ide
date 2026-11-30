//! Auto context in nested/flat trees, DOM mutations and document isolation.

use super::*;
use crate::document::retained::tests::View;
use gpui::{Entity, VisualTestContext};
use markup5ever_rcdom::NodeData;

#[gpui::test]
fn computed_cursor_auto_context_follows_nested_text(cx: &mut TestAppContext) {
    for (html, cursor) in [
        (
            "<button style='padding:0;border:0'><span><span>texttext</span></span></button>",
            Arrow,
        ),
        (
            "<p><a href='#'><span><span>texttext</span></span></a></p>",
            PointingHand,
        ),
        (
            "<p><span style='user-select:none'><span>texttext</span></span></p>",
            Arrow,
        ),
    ] {
        check(cx, html, 10., 10., cursor);
    }
}

#[gpui::test]
fn computed_cursor_explicit_values_precede_context(cx: &mut TestAppContext) {
    for (html, cursor) in [
        ("<p style='cursor:PoInTeR'>texttext</p>", PointingHand),
        (
            "<p style='cursor:url(cursor.cur), PoInTeR'><span><span>texttext</span></span></p>",
            PointingHand,
        ),
        ("<p style='cursor:wait'>texttext</p>", Arrow),
        (
            "<button style='padding:0;border:0;cursor:AuTo'>texttext</button>",
            Arrow,
        ),
        (
            "<a href='#' style='cursor:url(cursor.cur), AuTo'>texttext</a>",
            PointingHand,
        ),
        (
            "<p><a href='#' style='cursor:default'>texttext</a></p>",
            Arrow,
        ),
        (
            "<button style='padding:0;border:0;user-select:none;cursor:pointer'>texttext</button>",
            PointingHand,
        ),
        (
            "<button style='padding:0;border:0'><span style='cursor:text'>texttext</span></button>",
            IBeam,
        ),
        (
            "<button style='padding:0;border:0;cursor:pointer'><span style='cursor:auto'>texttext</span></button>",
            Arrow,
        ),
    ] {
        check(cx, html, 10., 10., cursor);
    }
}

#[gpui::test]
fn computed_cursor_uses_flat_tree_control_context(cx: &mut TestAppContext) {
    check(
        cx,
        "<div><template shadowrootmode='open'><button style='padding:0;border:0'><slot></slot></button></template><span>texttext</span></div>",
        10.,
        10.,
        Arrow,
    );
}

fn mutate(
    view: &Entity<View>,
    vcx: &mut VisualTestContext,
    tag: &str,
    name: &str,
    value: Option<&str>,
) {
    vcx.update(|_, cx| {
        view.update(cx, |view, _| {
            let mut stack = vec![view.doc.source_dom()];
            let element = loop {
                let node = stack.pop().expect("test element exists");
                if matches!(&node.data, NodeData::Element { name, .. } if &*name.local == tag) {
                    break node;
                }
                stack.extend(node.children.borrow().iter().cloned());
            };
            view.doc
                .apply(
                    &[crate::Mutation::Attribute {
                        element,
                        name: html5ever::QualName::new(None, html5ever::ns!(), name.into()),
                        value: value.map(str::to_owned),
                    }],
                    "",
                )
                .unwrap();
        })
    });
    frame(vcx);
}

#[gpui::test]
fn computed_cursor_refreshes_after_attribute_and_style_mutations(cx: &mut TestAppContext) {
    let (view, vcx) = open(cx, &page("<p><a><span>texttext</span></a></p>"));
    frame(vcx);
    vcx.simulate_mouse_move(point(px(10.), px(10.)), None, Modifiers::default());
    for (name, value, cursor) in [
        ("href", Some("#target"), PointingHand),
        ("style", Some("cursor:default"), Arrow),
        ("style", Some("cursor:text"), IBeam),
        ("style", Some("cursor:auto"), PointingHand),
        ("href", None, IBeam),
    ] {
        mutate(&view, vcx, "a", name, value);
        for _ in 0..2 {
            frame(vcx);
            assert_eq!(
                vcx.update(|window, _| window.rendered_cursor_style().unwrap_or(Arrow)),
                cursor,
                "{name}={value:?}"
            );
        }
    }
}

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
        use gpui::{ParentElement, Styled};
        let opts = crate::RenderOpts {
            text: gpui::TextStyle::default(),
            viewport: (200., 300.),
            normal_line_height: 1.31,
            cx: Default::default(),
            frag: Default::default(),
        };
        let side = |doc: &mut crate::Document| {
            doc.set_viewport(opts.viewport).unwrap();
            doc.render_viewport(&opts)
        };
        let (a, b) = (side(&mut self.a), side(&mut self.b));
        let a = crate::host::pointer::with_pointer(a, cx, |pair| &mut pair.a);
        let b = crate::host::pointer::with_pointer(b, cx, |pair| &mut pair.b);
        let half = |e: gpui::AnyElement| gpui::div().w(px(200.)).h(px(300.)).child(e);
        gpui::div().flex().child(half(a)).child(half(b))
    }
}

#[gpui::test]
fn computed_cursor_keeps_document_contexts_separate(cx: &mut TestAppContext) {
    let build = |html: &str| crate::Document::builder(&page(html), "").build().unwrap();
    let (_view, vcx) = cx.add_window_view(|_, _| Pair {
        a: build("<button style='padding:0;border:0'><span>texttext</span></button>"),
        b: build("<a href='#'><span>texttext</span></a>"),
    });
    frame(vcx);
    for (x, cursor) in [
        (10., Arrow),
        (210., PointingHand),
        (10., Arrow),
        (210., PointingHand),
    ] {
        vcx.simulate_mouse_move(point(px(x), px(10.)), None, Modifiers::default());
        frame(vcx);
        assert_eq!(
            vcx.update(|window, _| window.rendered_cursor_style().unwrap_or(Arrow)),
            cursor
        );
    }
}
