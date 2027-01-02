//! The physics: a value on a spring, and a drop between two of them.

/// Stiffness and damping.
pub(super) type Force = (f32, f32);

/// The edge of a drop that goes first, and the one that follows it.
pub(super) const LEADING: Force = (720.0, 46.0);
const TRAILING: Force = (430.0, 34.0);
const FADE: Force = (600.0, 50.0);
/// Nearer than this (px), and no faster (px/s), an edge stands in its place. A
/// spring creeps over the last pixel for several frames.
const PLACE: (f32, f32) = (1.2, 80.0);
/// The same for how much of a ground is seen: less than a step of its colour.
const SEEN: (f32, f32) = (0.04, 1.5);
/// The springs are counted in steps no longer than this, in seconds.
const STEP: f32 = 0.006;

#[derive(Clone, Copy, Default)]
pub(super) struct Spring {
    pub(super) at: f32,
    pub(super) speed: f32,
    pub(super) to: f32,
}

impl Spring {
    pub(super) fn resting(at: f32) -> Self {
        Self {
            at,
            speed: 0.0,
            to: at,
        }
    }

    pub(super) fn rest(&mut self) {
        *self = Self::resting(self.to);
    }

    pub(super) fn step(&mut self, (stiffness, damping): Force, dt: f32) {
        self.speed += (stiffness * (self.to - self.at) - damping * self.speed) * dt;
        self.at += self.speed * dt;
    }

    /// A travelling edge stops at the destination. Letting it pass would
    /// repaint the neighbouring cell again on the way back. Reversing the
    /// target before arrival keeps the current velocity.
    pub(super) fn glide(&mut self, force: Force, dt: f32) {
        let before = self.to - self.at;
        self.step(force, dt);
        if before * (self.to - self.at) <= 0.0 {
            self.rest();
        }
    }

    /// Of an edge.
    pub(super) fn stands(&self) -> bool {
        self.arrived(PLACE.0, PLACE.1)
    }

    pub(super) fn arrived(&self, place: f32, speed: f32) -> bool {
        (self.to - self.at).abs() < place && self.speed.abs() < speed
    }
}

/// Count `dt` seconds in short steps.
pub(super) fn steps(dt: f32, mut step: impl FnMut(f32)) {
    let count = (dt / STEP).ceil().max(2.0);
    for _ in 0..count as u32 {
        step(dt / count);
    }
}

/// A piece of a line with two edges on springs: the one ahead runs first, the
/// one behind catches up.
#[derive(Default)]
pub(super) struct Drop {
    pub(super) start: Spring,
    pub(super) end: Spring,
    /// From 0 to 1.
    pub(super) shown: Spring,
    forward: bool,
}

impl Drop {
    /// Go to `start..end`; at once where nothing is seen yet or `jump` is set.
    pub(super) fn aim(&mut self, start: f32, end: f32, jump: bool) {
        self.forward = start + end >= self.start.to + self.end.to;
        (self.start.to, self.end.to) = (start, end);
        if jump || self.shown.at < 0.02 {
            self.start.rest();
            self.end.rest();
        }
        self.shown.to = 1.0;
        if jump {
            self.shown.rest();
        }
    }

    /// What it belongs to has moved to `start..end`: go along, whatever is left
    /// of the way.
    pub(super) fn carry(&mut self, start: f32, end: f32) {
        self.start.at += start - self.start.to;
        self.end.at += end - self.end.to;
        (self.start.to, self.end.to) = (start, end);
    }

    /// Stand where it goes.
    pub(super) fn arrive(&mut self) {
        self.start.rest();
        self.end.rest();
        self.shown.rest();
    }

    pub(super) fn hide(&mut self) {
        self.shown.to = 0.0;
    }

    pub(super) fn step(&mut self, dt: f32) {
        let (start, end) = if self.forward {
            (TRAILING, LEADING)
        } else {
            (LEADING, TRAILING)
        };
        self.start.glide(start, dt);
        self.end.glide(end, dt);
        self.shown.step(FADE, dt);
    }

    /// Whether it still moves. One that has arrived stands exactly in its place.
    pub(super) fn moves(&mut self) -> bool {
        let still = self.start.stands() && self.end.stands() && self.shown.arrived(SEEN.0, SEEN.1);
        if still {
            self.start.rest();
            self.end.rest();
            self.shown.rest();
        }
        !still
    }

    /// The share of its thickness that is left while it runs.
    pub(super) fn thickness(&self) -> f32 {
        1.0 - 0.07 * ((self.start.speed + self.end.speed).abs() / 2800.0).min(1.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_drop_stretches_on_the_way_and_stops_in_its_place() {
        for (from, to) in [(0.0, 100.0), (100.0, 0.0)] {
            let mut drop = Drop::default();
            drop.aim(from, from + 40.0, true);
            assert!(!drop.moves());
            drop.aim(to, to + 40.0, false);
            let (mut longest, mut frames) = (0.0_f32, 0);
            while drop.moves() {
                steps(0.016, |dt| drop.step(dt));
                longest = longest.max(drop.end.at - drop.start.at);
                frames += 1;
                assert!(frames < 60, "a second is too long");
            }
            assert!(longest > 45.0, "the edge ahead runs first: {longest}");
            assert_eq!((drop.start.at, drop.end.at), (to, to + 40.0));
        }
    }

    /// Every frame of a strip paints its part of the window.
    #[test]
    fn no_frame_is_spent_on_what_cannot_be_seen() {
        let mut ground = Drop::default();
        ground.aim(0.0, 40.0, true);
        ground.aim(43.0, 83.0, false);
        let mut frames = 0;
        let left = loop {
            steps(0.014, |dt| ground.step(dt));
            frames += 1;
            let left = 43.0 - ground.start.at;
            if !ground.moves() {
                break left;
            }
        };
        assert!(frames <= 14, "the next row took {frames} frames");
        assert!(left < PLACE.0, "the last step is no jump: {left}");
        let mut appears = Drop::default();
        appears.aim(0.0, 40.0, false);
        let mut frames = 0;
        while appears.moves() {
            steps(0.014, |dt| appears.step(dt));
            frames += 1;
        }
        assert!(frames <= 16, "{frames}");
        assert_eq!(appears.shown.at, 1.0);
    }

    #[test]
    fn overflow_and_return_finish_without_a_second_pass() {
        for dt in [0.010, 0.016, 0.033] {
            let mut ground = Drop::default();
            ground.aim(0.0, 167.0, true);
            for (start, end) in [(167.0, 221.0), (0.0, 167.0)] {
                ground.aim(start, end, false);
                let mut elapsed = 0.0;
                while ground.moves() {
                    steps(dt, |step| ground.step(step));
                    elapsed += dt;
                    assert!((0.0..=167.0).contains(&ground.start.at));
                    assert!((167.0..=221.0).contains(&ground.end.at));
                    assert!(elapsed <= 0.24 + dt);
                }
                assert!(elapsed > 0.15);
                assert_eq!((ground.start.at, ground.end.at), (start, end));
                assert_eq!(ground.thickness(), 1.0);
            }
        }
    }

    #[test]
    fn a_reversal_keeps_momentum_until_the_edge_turns() {
        let mut ground = Drop::default();
        ground.aim(0.0, 40.0, true);
        ground.aim(170.0, 210.0, false);
        steps(0.032, |dt| ground.step(dt));
        let at = ground.start.at;
        ground.aim(0.0, 40.0, false);
        ground.step(0.001);
        assert!(ground.start.at > at);
        steps(0.4, |dt| ground.step(dt));
        assert!(!ground.moves());
        assert_eq!(ground.start.at, 0.0);
    }

    #[test]
    fn what_was_not_seen_does_not_come_from_afar() {
        let mut drop = Drop::default();
        drop.aim(300.0, 340.0, false);
        assert_eq!((drop.start.at, drop.end.at), (300.0, 340.0));
        assert_eq!(drop.shown.at, 0.0);
    }
}
