//! One ground on its way: where it is, where it goes and whose it is.

use super::spring::{Drop, LEADING, Spring, steps};
use gpui::{Rgba, SharedString};

/// A place along the way of a strip, and across it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Span {
    pub(super) start: f32,
    pub(super) end: f32,
    pub(super) side: f32,
    pub(super) thick: f32,
}

impl Span {
    /// Two rows of a wrapping strip can have the very same x coordinates.
    pub(super) fn overlap(self, other: Self) -> f32 {
        let along = self.end.min(other.end) - self.start.max(other.start);
        if along <= 0.0 {
            return 0.0;
        }
        let across =
            (self.side + self.thick).min(other.side + other.thick) - self.side.max(other.side);
        along * (across / self.thick.min(other.thick).max(1.0)).clamp(0.0, 1.0)
    }
}

#[derive(Default)]
pub(super) struct Track {
    side: Spring,
    drop: Drop,
    aim: Span,
    pub(super) color: Rgba,
    /// The item it belongs to.
    pub(super) of: Option<SharedString>,
}

impl Track {
    pub(super) fn opacity(&self) -> f32 {
        self.drop.shown.at.clamp(0.0, 1.0)
    }

    /// GPUI snaps both edges of the moving quad separately. Its passenger
    /// follows the centre between those same pixels. A subpixel tail that
    /// leaves both edges in place must not move the glass by itself.
    pub(super) fn offset(&self, scale: f32) -> f32 {
        let edge = |at: f32, to: f32| (at * scale).round() - (to * scale).round();
        let a = edge(self.drop.start.at, self.aim.start);
        let b = edge(self.drop.end.at, self.aim.end);
        (a + b) * 0.5 / scale
    }

    /// It is seen, or will be.
    pub(super) fn is_shown(&self) -> bool {
        self.drop.shown.to > 0.0
    }

    /// Go to the item `of`, which stands at `span`. `afresh`: do not come from
    /// the last place. `full`: be seen at once.
    pub(super) fn go(
        &mut self,
        of: &SharedString,
        span: Span,
        color: Rgba,
        afresh: bool,
        full: bool,
    ) {
        let same = self.of.as_ref() == Some(of) && self.is_shown();
        if same {
            self.stay(span);
        } else {
            if afresh {
                self.drop_it();
            }
            self.side.to = span.side;
            if self.drop.shown.at < 0.02 {
                self.side.rest();
            }
            self.drop.aim(span.start, span.end, false);
            self.of = Some(of.clone());
        }
        if full {
            self.drop.shown.rest();
        }
        (self.aim, self.color) = (span, color);
    }

    /// Its item stands at `span` now: the list was scrolled or resized.
    pub(super) fn stay(&mut self, span: Span) {
        self.side.at += span.side - self.side.to;
        self.side.to = span.side;
        self.drop.carry(span.start, span.end);
        self.aim = span;
    }

    /// Fade where it is.
    pub(super) fn hide(&mut self) {
        self.drop.hide();
    }

    /// Be gone.
    pub(super) fn drop_it(&mut self) {
        self.drop.hide();
        self.drop.shown.rest();
        self.of = None;
    }

    pub(super) fn step(&mut self, dt: f32, jump: bool) {
        if jump {
            self.drop.arrive();
            self.side.rest();
        }
        if self.side.at == self.side.to {
            steps(dt, |dt| self.drop.step(dt));
        } else {
            steps(dt, |dt| {
                self.drop.step(dt);
                self.side.glide(LEADING, dt);
            });
        }
    }

    pub(super) fn moves(&mut self) -> bool {
        let moving = self.drop.moves();
        if self.side.arrived(0.4, 8.0) {
            self.side.rest();
            moving
        } else {
            true
        }
    }

    /// The place and the colour of this moment.
    pub(super) fn now(&self) -> Option<(Span, Rgba)> {
        let shown = self.drop.shown.at.clamp(0.0, 1.0);
        if shown <= 0.005 {
            return None;
        }
        let mut color = self.color;
        color.a *= shown;
        let thick = self.aim.thick * self.drop.thickness();
        let span = Span {
            start: self.drop.start.at,
            end: self.drop.end.at,
            side: self.side.at + (self.aim.thick - thick) / 2.0,
            thick,
        };
        Some((span, color))
    }
}

#[cfg(test)]
#[path = "track_tests.rs"]
mod tests;
