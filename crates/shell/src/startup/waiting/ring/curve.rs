//! Movements that go on by themselves, from the commit that brings them.

use std::ops::Range;
use windows::Win32::Graphics::DirectComposition::{IDCompositionAnimation, IDCompositionDevice};
use windows::core::Result;

/// Steps in a second while the program still loads. Every frame of a movement
/// costs the graphics that the chat is waiting for, and a quick screen would make
/// three times as many. All movements share them.
pub(super) const STEPS: u32 = 48;

pub(super) struct Curves<'a>(pub(super) &'a IDCompositionDevice);

impl Curves<'_> {
    /// Round and round, `seconds` for a turn, as it is after `since` of them.
    pub(super) fn turn(&self, seconds: f32, since: f64) -> Result<IDCompositionAnimation> {
        let speed = 360.0 / seconds;
        let at = (since * f64::from(speed)).rem_euclid(360.0) as f32;
        // SAFETY: plain calls on live objects; there is only one segment.
        unsafe {
            let it = self.0.CreateAnimation()?;
            it.AddCubic(0.0, at, speed, 0.0, 0.0)?;
            Ok(it)
        }
    }

    /// Once from one value to another in these `steps`, slower and slower.
    pub(super) fn ease(
        &self,
        (from, to): (f32, f32),
        steps: Range<u32>,
    ) -> Result<IDCompositionAnimation> {
        let end = seconds(steps.end);
        // SAFETY: as above; the segments follow in time.
        unsafe {
            let it = self.0.CreateAnimation()?;
            if steps.start > 0 {
                it.AddCubic(0.0, from, 0.0, 0.0, 0.0)?;
            }
            for step in steps.clone() {
                let value = from + (to - from) * share(&steps, step);
                it.AddCubic(seconds(step), value, 0.0, 0.0, 0.0)?;
            }
            it.End(end, to)?;
            Ok(it)
        }
    }
}

pub(super) fn seconds(steps: u32) -> f64 {
    f64::from(steps) / f64::from(STEPS)
}

/// How much of the way is behind once `step` has been made.
pub(super) fn share(steps: &Range<u32>, step: u32) -> f32 {
    if step < steps.start {
        return 0.0;
    }
    let left = steps.end.saturating_sub(step + 1) as f32 / steps.len() as f32;
    1.0 - left * left
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_movement_begins_at_once_slows_down_and_comes_all_the_way() {
        let steps = 3..18;
        assert_eq!((share(&steps, 2), share(&steps, 17)), (0.0, 1.0));
        let far: Vec<_> = (3..18)
            .map(|step| share(&steps, step) - share(&steps, step - 1))
            .collect();
        assert!(far.iter().all(|step| (0.0..0.14).contains(step)));
        assert!(far.is_sorted_by(|a, b| a >= b));
    }
}
