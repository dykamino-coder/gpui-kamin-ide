//! The text owner's computed cursor precedes auto selection (CSS UI 4 §5.1.1).
//! Check the rendered cursor after a text hit and after frame replay.

use crate::document::retained::tests::{frame, open};
use gpui::CursorStyle::{Arrow, IBeam, PointingHand};
use gpui::{Modifiers, TestAppContext, point, px};

mod cascade;
mod context;
mod review;
mod seed;

fn page(body: &str) -> String {
    format!("<!doctype html><style>body{{margin:0;line-height:20px}}p{{margin:0}}</style>{body}")
}

fn check(cx: &mut TestAppContext, html: &str, x: f32, y: f32, expected: gpui::CursorStyle) {
    check_target(cx, html, x, y, expected, false);
}

fn check_target(
    cx: &mut TestAppContext,
    html: &str,
    x: f32,
    y: f32,
    expected: gpui::CursorStyle,
    fragment: bool,
) {
    let (view, vcx) = open(cx, &page(html));
    frame(vcx);
    for frame_no in 0..2 {
        vcx.simulate_mouse_move(point(px(x), px(y)), None, Modifiers::default());
        frame(vcx);
        assert_eq!(
            vcx.update(|window, _| window.rendered_cursor_style().unwrap_or(Arrow)),
            expected,
            "{html}, frame {frame_no}"
        );
        if fragment {
            let space = vcx.update(|_, cx| view.read(cx).doc.pointer_space());
            assert!(
                vcx.update(|window, _| window
                    .element_at(point(px(x), px(y)), space)
                    .is_some_and(|hit| hit.text)),
                "{html}: point must hit a text fragment"
            );
        }
        frame(vcx);
    }
}

#[gpui::test]
fn computed_cursor_pointer_on_button_text(cx: &mut TestAppContext) {
    check(
        cx,
        "<button style='cursor:pointer;padding:0;border:0'>texttext</button>",
        10.,
        10.,
        PointingHand,
    );
}

#[gpui::test]
fn computed_cursor_inherits_through_two_inline_levels(cx: &mut TestAppContext) {
    check(
        cx,
        "<p style='cursor:pointer'><span><span>texttext</span></span></p>",
        10.,
        10.,
        PointingHand,
    );
}

#[gpui::test]
fn computed_cursor_auto_link_text(cx: &mut TestAppContext) {
    check(
        cx,
        "<p><a href='#target' style='cursor:auto'>texttext</a></p>",
        10.,
        10.,
        IBeam,
    );
}

#[gpui::test]
fn computed_cursor_auto_button_text(cx: &mut TestAppContext) {
    check(
        cx,
        "<button style='padding:0;border:0'>texttext</button>",
        10.,
        10.,
        Arrow,
    );
}

#[gpui::test]
fn computed_cursor_auto_selectable_text(cx: &mut TestAppContext) {
    check(cx, "<p>texttext</p>", 10., 10., IBeam);
}

#[gpui::test]
fn computed_cursor_auto_unselectable_text(cx: &mut TestAppContext) {
    check(
        cx,
        "<p style='user-select:none'>texttext</p>",
        10.,
        10.,
        Arrow,
    );
}

#[gpui::test]
fn computed_cursor_explicit_default_text(cx: &mut TestAppContext) {
    check(
        cx,
        "<p style='cursor:default'>texttext</p>",
        10.,
        10.,
        Arrow,
    );
}

#[gpui::test]
fn computed_cursor_explicit_text_on_button(cx: &mut TestAppContext) {
    check(
        cx,
        "<button style='cursor:text;padding:0;border:0'>texttext</button>",
        10.,
        10.,
        IBeam,
    );
}

#[gpui::test]
fn computed_cursor_inherited_rtl_fragment(cx: &mut TestAppContext) {
    check_target(
        cx,
        "<p dir='rtl' style='width:100px;cursor:pointer'><span><span>טקסטטקסט</span></span></p>",
        90.,
        10.,
        PointingHand,
        true,
    );
}

#[gpui::test]
fn computed_cursor_inherited_vertical_fragment(cx: &mut TestAppContext) {
    check_target(
        cx,
        "<p style='writing-mode:vertical-rl;height:100px;cursor:pointer'><span><span>texttext</span></span></p>",
        10.,
        10.,
        PointingHand,
        true,
    );
}
