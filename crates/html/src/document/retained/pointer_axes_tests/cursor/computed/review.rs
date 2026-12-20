//! Review regressions: editable auto, UA links and matching text/box cursors.

use super::context::mutate;
use super::*;

#[gpui::test]
fn computed_cursor_contenteditable_auto_under_user_select_none(cx: &mut TestAppContext) {
    for html in [
        "<p><span contenteditable>texttext</span></p>",
        "<p><span contenteditable='TrUe'><span>texttext</span></span></p>",
        "<p><span contenteditable='plaintext-only'><span>texttext</span></span></p>",
        "<button style='padding:0;border:0'><span contenteditable>texttext</span></button>",
    ] {
        check_target(
            cx,
            &format!("<div style='user-select:none'>{html}</div>"),
            10.,
            10.,
            IBeam,
            false,
        );
    }
}

#[gpui::test]
fn computed_cursor_input_auto_under_user_select_none(cx: &mut TestAppContext) {
    check(
        cx,
        "<div style='user-select:none'><input value='texttext' style='display:block;padding:0;border:0;cursor:auto'></div>",
        10.,
        10.,
        IBeam,
    );
}

#[gpui::test]
fn computed_cursor_textarea_auto_under_user_select_none(cx: &mut TestAppContext) {
    check(
        cx,
        "<div style='user-select:none'><textarea style='display:block;padding:0;border:0;cursor:auto'>texttext</textarea></div>",
        10.,
        10.,
        IBeam,
    );
}

#[gpui::test]
fn computed_cursor_editable_auto_precedes_control_context(cx: &mut TestAppContext) {
    check_target(
        cx,
        "<button style='padding:0;border:0'><span contenteditable><span>texttext</span></span></button>",
        10.,
        10.,
        IBeam,
        true,
    );
}

#[gpui::test]
fn computed_cursor_editable_false_and_explicit_cursor(cx: &mut TestAppContext) {
    for (html, cursor) in [
        (
            "<div contenteditable style='user-select:none;cursor:pointer'>texttext</div>",
            PointingHand,
        ),
        (
            "<div contenteditable style='user-select:none'><span contenteditable='false'>texttext</span></div>",
            Arrow,
        ),
        (
            "<div contenteditable='false' style='user-select:none'>texttext</div>",
            Arrow,
        ),
    ] {
        check(cx, html, 10., 10., cursor);
    }
}

#[gpui::test]
fn computed_cursor_refreshes_after_editability_mutation(cx: &mut TestAppContext) {
    let (view, vcx) = open(cx, &page("<div style='user-select:none'>texttext</div>"));
    frame(vcx);
    vcx.simulate_mouse_move(point(px(10.), px(10.)), None, Modifiers::default());
    for (value, cursor) in [
        (Some("true"), IBeam),
        (Some("false"), Arrow),
        (Some("plaintext-only"), IBeam),
        (None, Arrow),
    ] {
        mutate(&view, vcx, "div", "contenteditable", value);
        for _ in 0..2 {
            frame(vcx);
            assert_eq!(
                vcx.update(|window, _| window.rendered_cursor_style().unwrap_or(Arrow)),
                cursor,
                "contenteditable={value:?}"
            );
        }
    }
}

#[gpui::test]
fn computed_cursor_ua_links_inherit_into_controls(cx: &mut TestAppContext) {
    for (html, cursor) in [
        (
            "<a href='#'><button style='padding:0;border:0'>texttext</button></a>",
            PointingHand,
        ),
        (
            "<a href='#'><button style='padding:0;border:0;cursor:auto'>texttext</button></a>",
            Arrow,
        ),
        (
            "<a href='#' style='cursor:auto'><span>texttext</span></a>",
            IBeam,
        ),
        ("<a><span>texttext</span></a>", IBeam),
        (
            "<div style='user-select:none'><a href='#'>texttext</a></div>",
            PointingHand,
        ),
    ] {
        check_target(cx, html, 10., 10., cursor, true);
    }
}

#[gpui::test]
fn computed_cursor_ua_link_value_is_pointer(cx: &mut TestAppContext) {
    use crate::dom::Node;
    for doctype in ["<!doctype html>", ""] {
        let (view, vcx) = open(
            cx,
            &format!("{doctype}<a href='#'>texttext</a><area href='#'>"),
        );
        frame(vcx);
        vcx.update(|_, cx| {
            let mut stack: Vec<_> = view.read(cx).doc.nodes().iter().collect();
            let mut links = 0;
            while let Some(node) = stack.pop() {
                if let Node::Element(e) = node {
                    if matches!(e.tag.as_str(), "a" | "area") {
                        assert_eq!(
                            e.style.used().inh.ui.cursor.as_deref(),
                            Some("pointer"),
                            "{}",
                            e.tag
                        );
                        links += 1;
                    }
                    stack.extend(e.children.iter());
                }
            }
            assert_eq!(links, 2);
        });
    }
}

#[gpui::test]
fn computed_cursor_url_pointer_matches_button_text_and_padding(cx: &mut TestAppContext) {
    for value in [
        "url(cursor.cur), pointer",
        "PoInTeR",
        "url(cursor-one.cur) 2 3, url(two.cur), PoInTeR",
    ] {
        let (view, vcx) = open(
            cx,
            &page(&format!(
                "<button style='display:block;width:200px;height:60px;padding:20px;border:0;text-align:left;cursor:{value}'>texttext</button>"
            )),
        );
        frame(vcx);
        for _ in 0..2 {
            for (x, y, text) in [(30., 30., true), (5., 5., false)] {
                let at = point(px(x), px(y));
                vcx.simulate_mouse_move(at, None, Modifiers::default());
                frame(vcx);
                let space = vcx.update(|_, cx| view.read(cx).doc.pointer_space());
                vcx.update(|window, _| {
                    let hit = window
                        .element_at(at, space)
                        .unwrap_or_else(|| panic!("button target at {x},{y}: {value}"));
                    assert_eq!(hit.text, text, "{value}: wrong test region");
                    assert_eq!(
                        window.rendered_cursor_style().unwrap_or(Arrow),
                        PointingHand,
                        "{value}: text={text}"
                    );
                });
            }
            frame(vcx);
        }
    }
}
