//! Auto context crosses folded wrappers and ordinary subtree restyling.

use super::context::mutate;
use super::*;

#[gpui::test]
fn computed_cursor_editable_document_wrappers(cx: &mut TestAppContext) {
    for html in [
        "<body contenteditable><div style='user-select:none'><span>texttext</span></div>",
        "<html contenteditable><body><div style='user-select:none'><span>texttext</span></div>",
    ] {
        check_target(cx, html, 10., 10., IBeam, true);
    }
}

#[gpui::test]
fn computed_cursor_editability_mutation_restyles_descendants(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page("<div style='user-select:none'><p><span>texttext</span></p></div>"),
    );
    frame(vcx);
    vcx.simulate_mouse_move(point(px(10.), px(10.)), None, Modifiers::default());
    for (value, cursor) in [(Some("true"), IBeam), (Some("false"), Arrow), (None, Arrow)] {
        mutate(&view, vcx, "div", "contenteditable", value);
        for _ in 0..2 {
            frame(vcx);
            assert_eq!(
                vcx.update(|window, _| window.rendered_cursor_style().unwrap_or(Arrow)),
                cursor
            );
        }
    }
}

#[gpui::test]
fn computed_cursor_wrapper_editability_mutation_restyles_descendants(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page("<body><div style='user-select:none'><span>texttext</span></div>"),
    );
    frame(vcx);
    vcx.simulate_mouse_move(point(px(10.), px(10.)), None, Modifiers::default());
    for (value, cursor) in [(Some("true"), IBeam), (Some("false"), Arrow), (None, Arrow)] {
        mutate(&view, vcx, "body", "contenteditable", value);
        for _ in 0..2 {
            frame(vcx);
            assert_eq!(
                vcx.update(|window, _| window.rendered_cursor_style().unwrap_or(Arrow)),
                cursor
            );
        }
    }
}

#[gpui::test]
fn computed_cursor_wrapper_context_survives_descendant_restyle(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<body contenteditable><div contenteditable=false style='user-select:none'><span>texttext</span></div>",
        ),
    );
    frame(vcx);
    vcx.simulate_mouse_move(point(px(10.), px(10.)), None, Modifiers::default());
    for (value, cursor) in [(None, IBeam), (Some("false"), Arrow), (Some("true"), IBeam)] {
        mutate(&view, vcx, "div", "contenteditable", value);
        for _ in 0..2 {
            frame(vcx);
            assert_eq!(
                vcx.update(|window, _| window.rendered_cursor_style().unwrap_or(Arrow)),
                cursor
            );
        }
    }
}
