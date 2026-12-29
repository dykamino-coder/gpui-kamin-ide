//! The switch: a drop runs from one end of the track to the other. The edge ahead
//! goes first, the one behind follows; under the finger the drop swells.

use super::spring::{Drop, Spring, steps};
use super::{Clock, next_frame};
use crate::colors::rgba;
use gpui::prelude::*;
use gpui::{
    AnyElement, App, Bounds, Context, EntityId, MouseUpEvent, Pixels, Rgba, SharedString, Window,
    canvas, div, point, px, size,
};
use kamin_theme::Palette;
use std::cell::RefCell;
use std::collections::HashMap;

use kamin_metrics::controls::{SWITCH_EDGE as EDGE, SWITCH_THUMB as DROP_W};
pub(crate) use kamin_metrics::controls::{SWITCH_HEIGHT as HEIGHT, SWITCH_WIDTH as WIDTH};
const DROP_H: f32 = HEIGHT - 2.0 * EDGE;
/// How much the drop grows while it is pressed.
const SWELL: (f32, f32) = (9.0, 6.0);

thread_local! {
    static PRESSED: RefCell<HashMap<SharedString, EntityId>> = RefCell::default();
    static DOWN: RefCell<Option<SharedString>> = const { RefCell::new(None) };
}

/// The row of the switch `id` is pressed: the drop swells until the button of the
/// mouse goes up.
pub(crate) fn press(id: &SharedString, cx: &mut App) {
    DOWN.set(Some(id.clone()));
    wake(id, cx);
}

fn wake(id: &SharedString, cx: &mut App) {
    if let Some(view) = PRESSED.with_borrow(|views| views.get(id).copied()) {
        cx.notify(view);
    }
}

/// The picture of a switch. The row it stands in takes the presses. `faded`: it
/// cannot be changed now.
pub(crate) fn knob(id: impl Into<SharedString>, on: bool, faded: bool, p: &Palette) -> AnyElement {
    let mut off = rgba(p.glass.off);
    if faded {
        off.a *= 0.5;
    }
    Knob {
        id: id.into(),
        on,
        faded,
        track: (off, rgba(p.accent_primary), rgba(p.switch_thumb())),
    }
    .into_any_element()
}

#[derive(IntoElement)]
struct Knob {
    id: SharedString,
    on: bool,
    faded: bool,
    track: (Rgba, Rgba, Rgba),
}

impl RenderOnce for Knob {
    fn render(self, _: &mut Window, _: &mut App) -> impl IntoElement {
        let Self {
            id,
            on,
            faded,
            track,
        } = self;
        let (new, up) = (id.clone(), id.clone());
        div()
            .relative()
            .flex_shrink_0()
            .w(px(WIDTH))
            .h(px(HEIGHT))
            .child(
                canvas(
                    |_, _, _| {},
                    move |_, (), window, _| {
                        window.on_mouse_event(move |_: &MouseUpEvent, _, _, cx| {
                            if DOWN.with_borrow(|down| down.as_ref() == Some(&up)) {
                                DOWN.set(None);
                                wake(&up, cx);
                            }
                        });
                    },
                )
                .absolute()
                .inset_0(),
            )
            .child(
                crate::ui::ticking::alone(
                    id,
                    move || View::new(new, on, track),
                    move |view: &mut View| {
                        (view.on, view.faded, view.track) = (on, faded, track);
                    },
                )
                .absolute()
                .inset_0(),
            )
    }
}

struct View {
    id: SharedString,
    on: bool,
    faded: bool,
    track: (Rgba, Rgba, Rgba),
    drop: Drop,
    /// 0 for off, 1 for on.
    fill: Spring,
    swell: Spring,
    clock: Clock,
}

fn place(on: bool) -> (f32, f32) {
    let start = if on { WIDTH - EDGE - DROP_W } else { EDGE };
    (start, start + DROP_W)
}

impl View {
    fn new(id: SharedString, on: bool, track: (Rgba, Rgba, Rgba)) -> Self {
        let mut drop = Drop::default();
        let (start, end) = place(on);
        drop.aim(start, end, true);
        Self {
            id,
            on,
            faded: false,
            track,
            drop,
            fill: Spring::resting(f32::from(u8::from(on))),
            swell: Spring::default(),
            clock: Clock::default(),
        }
    }

    fn advance(&mut self) -> bool {
        let jump = super::at_once();
        let dt = self.clock.tick();
        let (start, end) = place(self.on);
        self.drop.aim(start, end, jump);
        self.fill.to = f32::from(u8::from(self.on));
        let down = DOWN.with_borrow(|down| down.as_ref() == Some(&self.id));
        self.swell.to = f32::from(u8::from(down && !jump));
        if jump {
            self.fill.rest();
            self.swell.rest();
        }
        steps(dt, |dt| {
            self.drop.step(dt);
            self.fill.step((300.0, 34.0), dt);
            self.swell.step((360.0, 26.0), dt);
        });
        let still = self.fill.arrived(0.01, 0.1) && self.swell.arrived(0.01, 0.1);
        if still {
            self.fill.rest();
            self.swell.rest();
        }
        let moves = self.drop.moves() || !still;
        if !moves {
            self.clock.stop();
        }
        moves
    }

    /// The drop in the box of the switch, and its height.
    fn shape(&self) -> (f32, f32, f32) {
        let swell = self.swell.at.max(0.0);
        let (start, end) = (self.drop.start.at, self.drop.end.at);
        let width = (end - start).max(DROP_W / 2.0);
        // What is stretched is thinner: a drop keeps its volume.
        let volume = (DROP_W / width).powf(0.35).min(1.12);
        let height = (DROP_H + swell * SWELL.1) * volume;
        let middle = f32::midpoint(start, end);
        (middle, width + swell * SWELL.0, height)
    }
}

impl Render for View {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        PRESSED.with_borrow_mut(|views| views.insert(self.id.clone(), cx.entity_id()));
        if self.advance() {
            next_frame(window, cx);
        }
        let track = super::blend(self.track.0, self.track.1, self.fill.at.clamp(0.0, 1.0));
        let (middle, width, height) = self.shape();
        let mut white = self.track.2;
        if self.faded {
            white.a = 0.4;
        }
        canvas(
            |_, _, _| {},
            move |bounds: Bounds<Pixels>, (), window, _| {
                window.paint_quad(gpui::fill(bounds, track).corner_radii(px(HEIGHT / 2.0)));
                let from =
                    bounds.origin + point(px(middle - width / 2.0), px((HEIGHT - height) / 2.0));
                let drop = Bounds::new(from, size(px(width), px(height)));
                window.paint_quad(gpui::fill(drop, white).corner_radii(px(height / 2.0)));
            },
        )
        .size_full()
    }
}

impl std::ops::Drop for View {
    fn drop(&mut self) {
        PRESSED.with_borrow_mut(|views| views.remove(&self.id));
    }
}

#[cfg(test)]
#[path = "knob_tests.rs"]
mod tests;
