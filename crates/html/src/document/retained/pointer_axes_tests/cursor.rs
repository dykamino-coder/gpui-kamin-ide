//! The cursor over the document by Blink's priority (`EventHandler::
//! SelectCursor`): a control's own cursor (a resize corner) over the
//! element's `cursor`, the element's `cursor` over the I-beam of text, the
//! I-beam over the arrow.

use super::*;

fn cursor_at(
    view: &gpui::Entity<View>,
    vcx: &mut VisualTestContext,
    x: f32,
    y: f32,
) -> Option<gpui::CursorStyle> {
    at(view, vcx, x, y);
    vcx.update(|window, _| window.rendered_cursor_style())
}

/// The resize corner asks for the resize cursor over the box's own `cursor`.
/// (`overflow: hidden`: a scroll box with `resize` builds no corner today, a
/// separate defect of `render::blocks::flow::element`.)
#[gpui::test]
fn the_resize_corner_beats_the_elements_cursor(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page(
            "<div style='resize:both;overflow:hidden;width:100px;height:100px;cursor:pointer'></div>",
        ),
    );
    frame(vcx);
    assert_eq!(
        cursor_at(&view, vcx, 97., 97.),
        Some(gpui::CursorStyle::ResizeUpLeftDownRight),
        "the corner"
    );
    assert_eq!(
        cursor_at(&view, vcx, 50., 50.),
        Some(gpui::CursorStyle::PointingHand),
        "the box"
    );
}

/// A link inside a paragraph shows its `cursor`, not the paragraph's I-beam.
#[gpui::test]
fn a_link_in_text_shows_its_cursor(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page("<p><a style='cursor:pointer'>linklinklink</a> text text text</p>"),
    );
    frame(vcx);
    assert_eq!(
        cursor_at(&view, vcx, 10., 10.),
        Some(gpui::CursorStyle::PointingHand),
        "the link"
    );
}

/// Over vertical text with `cursor: auto` the I-beam of its paragraph shows.
#[gpui::test]
fn vertical_text_with_auto_shows_the_i_beam(cx: &mut TestAppContext) {
    let (view, vcx) = open(
        cx,
        &page("<p style='writing-mode:vertical-rl;height:100px'>text text</p>"),
    );
    frame(vcx);
    assert_eq!(
        cursor_at(&view, vcx, 10., 10.),
        Some(gpui::CursorStyle::IBeam),
        "vertical text"
    );
}
