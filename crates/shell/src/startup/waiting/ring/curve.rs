//! Movements that go on by themselves. Each can be taken up in the middle: the
//! picture in the window of the program goes on where the first one was.

use windows::Win32::Graphics::DirectComposition::{IDCompositionAnimation, IDCompositionDevice};
use windows::core::Result;

pub(super) struct Curves<'a> {
    pub(super) device: &'a IDCompositionDevice,
    /// Seconds since the first picture.
    pub(super) since: f64,
}

impl Curves<'_> {
    fn animation(&self) -> Result<IDCompositionAnimation> {
        // SAFETY: a plain call on a live device.
        unsafe { self.device.CreateAnimation() }
    }

    /// Round and round, `seconds` for a turn.
    pub(super) fn turn(&self, seconds: f32) -> Result<IDCompositionAnimation> {
        let it = self.animation()?;
        let speed = 360.0 / seconds;
        let at = (self.since * f64::from(speed)).rem_euclid(360.0) as f32;
        // SAFETY: as above; there is only one segment.
        unsafe { it.AddCubic(0.0, at, speed, 0.0, 0.0)? };
        Ok(it)
    }

    /// To and fro between two values, `seconds` there and back.
    pub(super) fn sway(&self, from: f32, to: f32, seconds: f32) -> Result<IDCompositionAnimation> {
        let it = self.animation()?;
        let phase = (self.since / f64::from(seconds)).fract() as f32 * 360.0 - 90.0;
        let (middle, half) = ((from + to) / 2.0, (to - from) / 2.0);
        // SAFETY: as above.
        unsafe { it.AddSinusoidal(0.0, middle, half, 1.0 / seconds, phase)? };
        Ok(it)
    }

    /// Once from one value to another, slower and slower. `begin` and `lasts` are
    /// seconds from the first picture.
    pub(super) fn ease(
        &self,
        (from, to): (f32, f32),
        begin: f64,
        lasts: f64,
    ) -> Result<IDCompositionAnimation> {
        let it = self.animation()?;
        let wait = begin - self.since;
        let gone = (-wait).max(0.0);
        // SAFETY: as above; the segments follow in time.
        unsafe {
            if gone >= lasts {
                it.AddCubic(0.0, to, 0.0, 0.0, 0.0)?;
                return Ok(it);
            }
            if wait > 0.0 {
                it.AddCubic(0.0, from, 0.0, 0.0, 0.0)?;
            }
            // from + (to - from) * (1 - left^3), where left goes down to zero.
            let left = (1.0 - gone / lasts) as f32;
            let (far, d) = (to - from, lasts as f32);
            it.AddCubic(
                wait.max(0.0),
                from + far * (1.0 - left.powi(3)),
                far * 3.0 * left * left / d,
                -far * 3.0 * left / (d * d),
                far / (d * d * d),
            )?;
            it.End(wait.max(0.0) + lasts - gone, to)?;
        }
        Ok(it)
    }
}
