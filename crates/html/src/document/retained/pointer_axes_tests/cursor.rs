//! The cursor over the document by Blink's priority (`EventHandler::
//! SelectCursor`): a control's own cursor (a resize corner) over the
//! element's `cursor`, the element's `cursor` over the I-beam of text, the
//! I-beam over the arrow.

use super::*;

mod computed;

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

/// A block (key 1, a quad) whose last box (key 2, a pointer cursor over the
/// block) paints no command, recorded as one retained paint, then the next
/// block (key 3): a later frame replays the record (`replays`) or paints
/// it again.
struct Recorded {
    kept: std::rc::Rc<std::cell::RefCell<Option<gpui::RetainedPaint>>>,
    replays: bool,
}

impl gpui::Render for Recorded {
    fn render(
        &mut self,
        _: &mut gpui::Window,
        _: &mut gpui::Context<Self>,
    ) -> impl gpui::IntoElement {
        use gpui::Styled;
        let kept = self.kept.clone();
        let replays = self.replays;
        gpui::canvas(
            |_, _, _| {},
            move |_, _, window, _| {
                let rect =
                    |y: f32| gpui::Bounds::new(point(px(0.), px(y)), gpui::size(px(100.), px(20.)));
                let corners = gpui::Corners::default();
                let block = |window: &mut gpui::Window, key: u64, y: f32| {
                    window.record_hit(key, rect(y), corners, None, false);
                    window.paint_quad(gpui::fill(rect(y), gpui::black()));
                };
                window.with_hit_space(1, |window| {
                    let replay = kept.borrow().clone().filter(|_| replays);
                    let paint = match replay {
                        Some(record) => window.replay_retained_paint(&record),
                        None => {
                            let cursor = Some(gpui::CursorStyle::PointingHand);
                            let recorded = window.record_retained_paint(|window| {
                                block(window, 1, 0.);
                                window.record_hit(2, rect(0.), corners, cursor, false);
                            });
                            recorded.1
                        }
                    };
                    *kept.borrow_mut() = Some(paint);
                    block(window, 3, 20.);
                });
            },
        )
        .size_full()
    }
}

/// The empty last box stands before the command after the record, as the
/// next block's entry does: the replayed record keeps the first entry, and
/// the next block keeps its own.
#[gpui::test]
fn an_empty_last_box_keeps_its_entry_in_a_replayed_record(cx: &mut TestAppContext) {
    let pointer = Some((2, Some(gpui::CursorStyle::PointingHand)));
    for replays in [false, true] {
        let kept = std::rc::Rc::default();
        let recorded = Recorded {
            kept: std::rc::Rc::clone(&kept),
            replays,
        };
        let (view, vcx) = cx.add_window_view(|_, _| recorded);
        let hit = |vcx: &mut VisualTestContext, y: f32| {
            let at = point(px(5.), px(y));
            vcx.update(|window, _| window.element_at(at, 1).map(|t| (t.key, t.cursor)))
        };
        for frames in 0..3 {
            vcx.update(|window, cx| {
                view.update(cx, |_, cx| cx.notify());
                window.refresh();
            });
            frame(vcx);
            let what = format!("replays {replays}, frame {frames}");
            assert!(kept.borrow().is_some(), "{what}: recorded");
            assert_eq!(hit(vcx, 5.), pointer, "{what}: the empty last box");
            assert_eq!(
                hit(vcx, 25.).map(|h| h.0),
                Some(3),
                "{what}: the next block"
            );
        }
    }
}
