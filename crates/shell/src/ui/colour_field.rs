//! Picking a colour: a field of all strengths and brightnesses of one hue, and
//! a bar of the hues.

use crate::backdrop::{Hsv, Tint};
use crate::ui::slider::{follow, thumb};
use gpui::prelude::*;
use gpui::{
    AnyElement, App, Bounds, Pixels, Point, Rgba, Window, canvas, div, fill, linear_color_stop,
    linear_gradient, point, px, size,
};

const RADIUS: f32 = 10.0;
const BAR: f32 = 12.0;

/// `changed` is told the colour and whether the person let go of it.
pub(crate) fn field(
    id: &'static str,
    Hsv([hue, strength, light]): Hsv,
    height: f32,
    changed: impl Fn(Hsv, bool, &mut App) + 'static,
) -> AnyElement {
    let paint = canvas(
        |_, _, _| {},
        move |at, (), window, _| {
            let pure = Tint::from(Hsv([hue, 1.0, 1.0])).rgba();
            let radii = gpui::Corners::all(px(RADIUS));
            let mut layer = |ground: gpui::Background| {
                window.paint_quad(fill(at, ground).corner_radii(radii));
            };
            layer(pure.into());
            layer(slope(90.0, white(1.0), white(0.0)));
            layer(slope(180.0, black(0.0), black(1.0)));
            let middle = point(
                at.left() + at.size.width * strength,
                at.top() + at.size.height * (1.0 - light),
            );
            thumb(
                middle,
                Tint::from(Hsv([hue, strength, light])).rgba(),
                window,
            );
            follow(id, at, window, move |at, pointer, done, cx| {
                let [x, y] = shares(at, pointer);
                changed(Hsv([hue, x, 1.0 - y]), done, cx);
            });
        },
    );
    frame(id, height)
        .child(paint.size_full())
        .into_any_element()
}

/// The hues from red to red.
pub(crate) fn hues(
    id: &'static str,
    Hsv([hue, strength, light]): Hsv,
    changed: impl Fn(Hsv, bool, &mut App) + 'static,
) -> AnyElement {
    let paint = canvas(
        |_, _, _| {},
        move |at, (), window, _| {
            paint_hues(at, window);
            let middle = point(at.left() + at.size.width * hue, at.center().y);
            thumb(middle, Tint::from(Hsv([hue, 1.0, 1.0])).rgba(), window);
            follow(id, at, window, move |at, pointer, done, cx| {
                let [x, _] = shares(at, pointer);
                // The end of the bar is the red of its beginning.
                changed(Hsv([x.min(0.9999), strength, light]), done, cx);
            });
        },
    );
    frame(id, BAR).child(paint.size_full()).into_any_element()
}

/// Six slopes from one pure colour to the next; the outer two are round.
fn paint_hues(at: Bounds<Pixels>, window: &mut Window) {
    let pure = |sixth: usize| Tint::from(Hsv([(sixth % 6) as f32 / 6.0, 1.0, 1.0])).rgba();
    let width = at.size.width / 6.0;
    let round = px(BAR / 2.0);
    for sixth in 0..6 {
        let part = Bounds::new(
            at.origin + point(width * sixth as f32, px(0.0)),
            size(width, at.size.height),
        );
        let end = |outer: bool| if outer { round } else { px(0.0) };
        let (left, right) = (end(sixth == 0), end(sixth == 5));
        let radii = gpui::Corners {
            top_left: left,
            bottom_left: left,
            top_right: right,
            bottom_right: right,
        };
        let ground = slope(90.0, pure(sixth), pure(sixth + 1));
        window.paint_quad(fill(part, ground).corner_radii(radii));
    }
}

fn frame(id: &'static str, height: f32) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .relative()
        .w_full()
        .h(px(height))
        .cursor_pointer()
        .child(crate::probe::registry::probe_area(id))
}

fn slope(angle: f32, from: Rgba, to: Rgba) -> gpui::Background {
    linear_gradient(
        angle,
        linear_color_stop(from, 0.0),
        linear_color_stop(to, 1.0),
    )
}

fn white(a: f32) -> Rgba {
    Rgba {
        r: 1.0,
        g: 1.0,
        b: 1.0,
        a,
    }
}

fn black(a: f32) -> Rgba {
    Rgba {
        a,
        ..Default::default()
    }
}

/// Where the pointer is in `at`, from 0 to 1 on both ways.
fn shares(at: Bounds<Pixels>, pointer: Point<Pixels>) -> [f32; 2] {
    let of = |v: Pixels, whole: Pixels| (v / whole.max(px(1.0))).clamp(0.0, 1.0);
    let from = pointer - at.origin;
    [of(from.x, at.size.width), of(from.y, at.size.height)]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pointer_outside_holds_the_colour_at_the_edge() {
        let at = Bounds::new(point(px(10.0), px(20.0)), size(px(200.0), px(100.0)));
        assert_eq!(shares(at, point(px(110.0), px(45.0))), [0.5, 0.25]);
        assert_eq!(shares(at, point(px(-5.0), px(900.0))), [0.0, 1.0]);
    }
}
