//! One measured phase for the entire window. Reversals start at the last
//! painted position. Hosts with their own raster keep it until the last frame.

use gpui::{Context, Window};
use kamin_metrics::{
    self as m,
    controls::{EASE_ENTER, MOTION_FOLD},
};
use std::{cell::Cell, time::Instant};

#[derive(Clone, Copy)]
struct Trip {
    start: Instant,
    from: f32,
    to: f32,
}

impl Trip {
    fn sample(self, elapsed: f32) -> f32 {
        let delta = self.to - self.from;
        let span = MOTION_FOLD as f32 * delta.abs().sqrt();
        if elapsed >= span {
            self.to
        } else if elapsed <= 0.0 {
            self.from
        } else {
            self.from + delta * super::way::bezier(EASE_ENTER, elapsed / span)
        }
    }
}

/// Доля ширины кнопок, которые появляются вместе и раздвигают соседей.
/// При восстановлении окна первый кадр уже окончательный.
#[derive(Default)]
pub(crate) struct Fold(Option<Trip>);

impl Fold {
    pub(crate) fn show<V: 'static>(&mut self, on: bool, window: &Window, cx: &Context<V>) -> f32 {
        let now = Instant::now();
        let to = f32::from(on);
        let trip = self.0.get_or_insert(Trip {
            start: now,
            from: to,
            to,
        });
        let from = trip.sample(now.duration_since(trip.start).as_secs_f32() * 1000.0);
        if super::at_once() || from == to {
            *trip = Trip {
                start: now,
                from: to,
                to,
            };
            return to;
        }
        if trip.to != to {
            *trip = Trip {
                start: now,
                from,
                to,
            };
        }
        super::next_frame(window, cx);
        from
    }
}

thread_local! {
    static TRIP: Cell<Option<Trip>> = const { Cell::new(None) };
}

pub(crate) fn choose(on: bool) {
    if on == m::islands() {
        return;
    }
    let from = m::separation();
    let to = f32::from(on);
    if super::large_at_once() || from == to {
        TRIP.set(None);
        m::set_islands(on);
    } else {
        m::aim_islands(on);
        TRIP.set(Some(Trip {
            start: Instant::now(),
            from,
            to,
        }));
    }
}

pub(crate) fn advance<V: 'static>(window: &Window, cx: &Context<V>) {
    let Some(trip) = TRIP.get() else { return };
    let phase = trip.sample(trip.start.elapsed().as_secs_f32() * 1000.0);
    // Once even the widest corner is within half a physical pixel,
    // settle the whole window. Do not lay out subpixel tails for 80 ms.
    let remaining = (phase - trip.to).abs() * window.scale_factor() * m::ISLAND_RADIUS;
    m::set_separation(if remaining < 0.5 { trip.to } else { phase });
    if m::layout_moving() {
        super::next_frame(window, cx);
    } else {
        TRIP.set(None);
    }
}

/// A local example uses the same trajectory, including a mid-trip reversal.
/// Sampling it never writes the real window geometry or resizes a guest.
pub(crate) fn preview(on: bool, window: &mut Window, cx: &mut gpui::App) -> f32 {
    let to = f32::from(on);
    if super::large_at_once() {
        return to;
    }
    let now = Instant::now();
    let state = window.use_keyed_state("design-layout-preview", cx, |_, _| {
        Cell::new(Trip {
            start: now,
            from: to,
            to,
        })
    });
    let cell = state.read(cx);
    let trip = cell.get();
    let shown = trip.sample(now.duration_since(trip.start).as_secs_f32() * 1000.);
    if trip.to != to {
        cell.set(Trip {
            start: now,
            from: shown,
            to,
        });
    }
    if (shown - to).abs() * window.scale_factor() * m::ISLAND_RADIUS < 0.5 {
        cell.set(Trip {
            start: now,
            from: to,
            to,
        });
        return to;
    }
    super::request(window, window.current_view());
    shown
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoints_and_reversal_are_continuous() {
        let first = Trip {
            start: Instant::now(),
            from: 0.0,
            to: 1.0,
        };
        let duration = MOTION_FOLD as f32;
        let mid = first.sample(duration / 3.0);
        assert!(mid > 0.0 && mid < 1.0);
        assert_eq!(first.sample(duration), 1.0);
        let back = Trip {
            from: mid,
            to: 0.0,
            ..first
        };
        assert_eq!(back.sample(0.0), mid);
        assert_eq!(back.sample(duration), 0.0);
        let mut last = mid;
        for ms in 1..=MOTION_FOLD {
            let sample = back.sample(ms as f32);
            assert!((0.0..=last).contains(&sample));
            last = sample;
        }
    }
}
