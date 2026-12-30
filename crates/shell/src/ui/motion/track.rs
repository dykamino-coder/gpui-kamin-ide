//! One ground on its way: where it is, where it goes and whose it is.

use super::spring::{Drop, steps};
use gpui::{Rgba, SharedString};

/// A place along the way of a strip, and across it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Span {
    pub(super) start: f32,
    pub(super) end: f32,
    pub(super) side: f32,
    pub(super) thick: f32,
}

#[derive(Default)]
pub(super) struct Track {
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
        }
        steps(dt, |dt| self.drop.step(dt));
    }

    pub(super) fn moves(&mut self) -> bool {
        self.drop.moves()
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
            side: self.aim.side + (self.aim.thick - thick) / 2.0,
            thick,
        };
        Some((span, color))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn span(start: f32) -> Span {
        Span {
            start,
            end: start + 40.0,
            side: 0.0,
            thick: 30.0,
        }
    }

    fn place(track: &Track) -> Option<f32> {
        track.now().map(|(span, _)| span.start)
    }

    #[test]
    fn a_ground_stays_with_its_item_when_the_list_moves() {
        let mut track = Track::default();
        let (a, b): (SharedString, SharedString) = ("a".into(), "b".into());
        track.go(&a, span(0.0), Rgba::default(), true, true);
        assert_eq!(place(&track), Some(0.0));
        track.go(&a, span(-30.0), Rgba::default(), false, true);
        assert_eq!(place(&track), Some(-30.0), "scrolled, not travelled");
        assert!(!track.moves());
        track.go(&b, span(50.0), Rgba::default(), false, true);
        assert_eq!(place(&track), Some(-30.0), "it sets out from the last item");
        track.step(0.016, false);
        let before = place(&track).unwrap();
        track.go(&b, span(60.0), Rgba::default(), false, true);
        assert!((place(&track).unwrap() - before - 10.0).abs() < 0.01);
        track.stay(span(80.0));
        assert!((place(&track).unwrap() - before - 30.0).abs() < 0.01);
        track.go(&a, span(200.0), Rgba::default(), true, true);
        assert_eq!(place(&track), Some(200.0), "afresh");
        track.drop_it();
        assert_eq!(place(&track), None);
    }

    #[test]
    fn no_passenger_frame_when_both_edges_stay_in_the_same_pixels() {
        for scale in [0.85, 1.0, 1.25, 1.5, 1.875, 2.25] {
            let mut track = Track::default();
            let cell = span(300.0 / scale);
            track.go(&"row".into(), cell, Rgba::default(), true, true);
            track.drop.start.at -= 0.49 / scale;
            assert_eq!(track.offset(scale), 0.0);
            track.drop.start.at -= 0.02 / scale;
            assert!((track.offset(scale) * scale + 0.5).abs() < 0.001);
        }
    }

    #[test]
    fn invisible_destination_keeps_the_pointer_spring() {
        let mut track = Track::default();
        let clear = Rgba::default();
        track.go(&"selected".into(), span(0.0), clear, true, true);
        track.go(
            &"plain".into(),
            span(50.0),
            gpui::rgb(0xffffff),
            false,
            false,
        );
        assert_eq!(track.offset(1.0), -50.0);
        track.step(0.05, false);
        let (middle, _) = track.now().unwrap();
        let center = (middle.start.round() + middle.end.round()) * 0.5;
        assert!(center > 20.0 && center < 70.0);
        assert!((track.offset(1.0) + 70.0 - center).abs() < 0.001);
        track.go(&"selected".into(), span(0.0), clear, false, false);
        let (reversed, _) = track.now().unwrap();
        assert_eq!((reversed.start, reversed.end), (middle.start, middle.end));
        assert!((track.offset(1.0) + 20.0 - center).abs() < 0.001);
        for _ in 0..90 {
            track.step(0.016, false);
        }
        assert!(!track.moves());
        assert!(track.offset(1.0).abs() < 0.01);
    }
}
