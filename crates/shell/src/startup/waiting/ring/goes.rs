//! What the ring does over the window: opens it, goes to its place, leaves.

use super::tree::{SIGN, Tree, WORDS};
use windows::Win32::Graphics::Direct2D::Common::D2D_RECT_F;
use windows::core::Result;

/// The ground opens the window, and the ring goes to its place in it.
const OPENS: f64 = 0.3;
const GOES: f64 = 0.5;
/// The green answer, and when the ring begins to leave after it.
const GREEN: f64 = 0.14;
const STAYS: f64 = 0.16;
const LEAVES: f64 = 0.32;
/// Farther than any window.
const FAR: f32 = 1.0e5;

impl Tree {
    /// The ring is not seen below `line`, in pixels of the window.
    pub(crate) fn cut(&self, line: Option<f32>) -> Result<()> {
        let seen = D2D_RECT_F {
            left: -FAR,
            top: -FAR,
            right: FAR,
            bottom: line.unwrap_or(FAR),
        };
        // SAFETY: a plain call on a live object of this device.
        unsafe { self.stage.SetClip2(&seen)? };
        self.commit()
    }

    /// Opens the window: only the ring stays, with the sign in its middle.
    pub(crate) fn open(&self) -> Result<()> {
        let curves = self.curves(0.0);
        // SAFETY: plain calls on live objects of this device.
        unsafe {
            (self.behind).SetOpacity(&curves.ease((1.0, 0.0), 0.0, OPENS)?)?;
            let words = self.device.CreateEffectGroup()?;
            words.SetOpacity(&curves.ease((1.0, 0.0), 0.0, OPENS)?)?;
            self.floors[WORDS].SetEffect(&words)?;
            self.floors[SIGN].SetOffsetY(&curves.ease((0.0, -self.down), 0.0, GOES)?)?;
        }
        self.commit()
    }

    /// The ring goes `to` a place of the window, `size` of what it was.
    pub(crate) fn dock(&self, to: (f32, f32), size: f32) -> Result<()> {
        let curves = self.curves(0.0);
        // SAFETY: plain calls on live objects of this device.
        unsafe {
            let (x, y) = ((self.window.0 / 2) as f32, (self.window.1 / 2) as f32);
            (self.ring).SetOffsetX(&curves.ease((x, to.0.round()), 0.0, GOES)?)?;
            (self.ring).SetOffsetY(&curves.ease((y, to.1.round()), 0.0, GOES)?)?;
            let shrinks = curves.ease((1.0, size), 0.0, GOES)?;
            self.size.SetScaleX(&shrinks)?;
            self.size.SetScaleY(&shrinks)?;
            self.grows.SetCenterX2(to.0)?;
            self.grows.SetCenterY2(to.1)?;
        }
        self.commit()
    }

    /// The green answer, then all that is left dissolves. Seconds until it is gone.
    pub(crate) fn leave(&self, ready: bool) -> Result<f64> {
        let curves = self.curves(0.0);
        let begin = if ready { STAYS } else { 0.0 };
        // SAFETY: plain calls on live objects of this device.
        unsafe {
            if ready {
                for effect in &self.ready {
                    effect.SetOpacity(&curves.ease((0.0, 1.0), 0.0, GREEN)?)?;
                }
                for effect in &self.loads {
                    effect.SetOpacity(&curves.ease((1.0, 0.0), 0.0, GREEN)?)?;
                }
            }
            (self.whole).SetOpacity(&curves.ease((1.0, 0.0), begin, LEAVES)?)?;
            let grows = curves.ease((1.0, 1.07), begin, LEAVES)?;
            self.grows.SetScaleX(&grows)?;
            self.grows.SetScaleY(&grows)?;
        }
        self.commit()?;
        Ok(begin + LEAVES)
    }
}
