//! The colour of a chat on the canvas: a line under its head that fades to both
//! sides. The page draws it under its own hints and menus (`page_head::tint`,
//! `.chat-header`); the program does on the cover of a page that is not there yet.

use crate::colors::tint;
use crate::ui::sessions::mark::own_color;
use gpui::prelude::*;
use gpui::{AnyElement, Bounds, Pixels, Rgba, canvas, linear_color_stop, linear_gradient, px};
use kamin_metrics::PANEL_HEAD;
use kamin_model::Session;
use kamin_theme::Palette;

const THICK: f32 = 2.0;
/// The chat in use has it a little brighter.
const ACTIVE: f32 = 1.0;
const QUIET: f32 = 0.75;
/// How far from each side it has its full colour.
const FADE: f32 = 0.35;

/// Nothing for a chat without a colour.
pub(super) fn line_color(session: &Session, active: bool, p: &Palette) -> Option<Rgba> {
    Some(tint(
        own_color(session, p)?,
        if active { ACTIVE } else { QUIET },
    ))
}

/// Lies in the box of the page, as the line of the page does.
pub(super) fn tint_line(session: &Session, active: bool, p: &Palette) -> Option<AnyElement> {
    let color = line_color(session, active, p)?;
    // The ends are the same colour without its alpha: another one would show.
    let clear = tint(color, 0.0);
    let fill = linear_gradient(
        90.0,
        linear_color_stop(clear, 0.0),
        linear_color_stop(clear, 1.0),
    )
    .with_stops(&[
        linear_color_stop(clear, 0.0),
        linear_color_stop(color, FADE),
        linear_color_stop(color, 1.0 - FADE),
        linear_color_stop(clear, 1.0),
    ]);
    let line = canvas(
        |_, _, _| {},
        move |area, (), window, _| {
            let at = place(area, window.scale_factor());
            window.paint_quad(gpui::fill(at, fill));
        },
    );
    Some(line.absolute().inset_0().into_any_element())
}

/// The last of the head, in whole pixels of the screen: between two of them the
/// line would be a blur, and another one in each chat.
fn place(area: Bounds<Pixels>, scale: f32) -> Bounds<Pixels> {
    let whole = |v: f32| (v * scale).round();
    let thick = whole(THICK).max(1.0);
    let bottom = whole(f32::from(area.top()) + PANEL_HEAD);
    let (left, right) = (whole(area.left().into()), whole(area.right().into()));
    let at = |v: f32| px(v / scale);
    Bounds::from_corners(
        gpui::point(at(left), at(bottom - thick)),
        gpui::point(at(right), at(bottom)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, size};

    #[test]
    fn the_line_is_whole_pixels_at_the_end_of_the_head_at_every_scale() {
        for scale in [1.0, 1.25, 1.5, 1.75, 2.0, 2.25, 3.0] {
            for top in [41.0, 41.3, 700.66, -12.4] {
                let area = Bounds::new(point(px(9.4), px(top)), size(px(401.3), px(600.0)));
                let line = place(area, scale);
                let pixels = [line.left(), line.right(), line.top(), line.bottom()]
                    .map(|v| f32::from(v) * scale);
                for v in pixels {
                    assert!((v - v.round()).abs() < 0.01, "{v} at {scale}");
                }
                let thick = pixels[3] - pixels[2];
                assert!((thick - (THICK * scale).round()).abs() < 0.01);
                let end = (top + PANEL_HEAD) * scale;
                assert!((pixels[3] - end).abs() <= 0.51, "{end} at {scale}");
            }
        }
    }
}
