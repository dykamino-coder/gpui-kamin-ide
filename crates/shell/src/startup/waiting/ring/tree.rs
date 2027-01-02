//! The layers as visuals of DirectComposition.

use super::art::Ring;
use super::curve::{Curves, seconds};
use super::lay::over;
use super::layer::Layer;
use std::ops::Range;
use std::time::Duration;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::DirectComposition::*;
use windows::core::{Interface as _, Result};

pub(crate) struct Tree {
    pub(super) device: IDCompositionDevice,
    pub(super) surfaces: IDCompositionSurfaceFactory,
    pub(super) context: ID3D11DeviceContext,
    pub(crate) root: IDCompositionVisual,
    /// Behind the ring: the ground of the window and the cross.
    back: IDCompositionVisual,
    /// Of the ring around its middle.
    size: IDCompositionScaleTransform,
    /// One over another: the disc, the words, the haze and the sign.
    floors: [IDCompositionVisual; 4],
    words: Vec<(usize, IDCompositionVisual)>,
    /// Of each haze, and its seconds for a turn.
    turns: Vec<(IDCompositionRotateTransform, f32)>,
}

const DISC: usize = 0;
const WORDS: usize = 1;
const HAZE: usize = 2;
const SIGN: usize = 3;

/// In which steps the parts dissolve. The window has signs of its own, and one may
/// be where the disc is: the sign of the ring is gone before that one is seen.
const GROUND: Range<u32> = 0..15;
const SAID: Range<u32> = 0..5;
const RING: Range<u32> = 5..15;
/// The ring opens so much meanwhile.
const GROWS: f32 = 1.08;

impl Tree {
    /// The pictures are made with `d3d` and gone with the tree. Nothing moves yet:
    /// every frame that does takes from the start of the program.
    pub(crate) fn new(
        device: &IDCompositionDevice,
        d3d: &ID3D11Device,
        window: (u32, u32),
        behind: &[Layer; 2],
        ring: &Ring,
    ) -> Result<Self> {
        // SAFETY: plain calls on live objects of this device.
        unsafe {
            let root = device.CreateVisual()?;
            let (back, middle) = (device.CreateVisual()?, device.CreateVisual()?);
            for part in [&back, &middle] {
                part.SetOffsetX2((window.0 / 2) as f32)?;
                part.SetOffsetY2((window.1 / 2) as f32)?;
                over(&root, part)?;
            }
            let size = device.CreateScaleTransform()?;
            middle.SetTransform(&size)?;
            let mut floors = Vec::new();
            for _ in 0..4 {
                let floor = device.CreateVisual()?;
                over(&middle, &floor)?;
                floors.push(floor);
            }
            let mut it = Self {
                device: device.clone(),
                surfaces: (device.cast::<IDCompositionDevice2>()?).CreateSurfaceFactory(d3d)?,
                context: d3d.GetImmediateContext()?,
                root,
                back,
                size,
                floors: floors.try_into().ok().expect("four"),
                words: Vec::new(),
                turns: Vec::new(),
            };
            let [ground, cross] = behind;
            over(&it.back, &it.soft(ground, None)?)?;
            over(&it.back, &it.still(cross)?)?;
            for layer in [&ring.base, &ring.arc] {
                over(&it.floors[DISC], &it.soft(layer, None)?)?;
            }
            // Less than zero: against the clock.
            for (layer, seconds) in ring.smoke.iter().zip([17.0, -29.0]) {
                let turns = it.around(layer)?;
                over(&it.floors[HAZE], &it.soft(layer, Some(&turns))?)?;
                it.turns.push((turns, seconds));
            }
            Ok(it)
        }
    }

    /// The start takes long: the haze turns, for `since` already.
    pub(crate) fn live(&self, since: Duration) -> Result<()> {
        for (turns, seconds) in &self.turns {
            let turn = Curves(&self.device).turn(*seconds, since.as_secs_f64())?;
            // SAFETY: a plain call on live objects of this device.
            unsafe { turns.SetAngle(&turn)? };
        }
        self.commit()
    }

    /// The words, below the haze, and the sign above it. Instead of those before.
    pub(crate) fn say(&mut self, words: &Layer, sign: Option<&Layer>) -> Result<()> {
        for (floor, before) in std::mem::take(&mut self.words) {
            // SAFETY: added to this floor below.
            unsafe { self.floors[floor].RemoveVisual(&before)? };
        }
        let sign = sign.map(|sign| (SIGN, sign));
        for (floor, layer) in std::iter::once((WORDS, words)).chain(sign) {
            let visual = self.still(layer)?;
            over(&self.floors[floor], &visual)?;
            self.words.push((floor, visual));
        }
        Ok(())
    }

    /// The ground dissolves and the ring opens over the window. How long that lasts.
    pub(crate) fn leave(&self) -> Result<Duration> {
        let curves = Curves(&self.device);
        // SAFETY: plain calls on live objects of this device.
        unsafe {
            let [disc, words, haze, sign] = &self.floors;
            for (part, steps) in [
                (&self.back, GROUND),
                (words, SAID),
                (sign, SAID),
                (disc, RING),
                (haze, RING),
            ] {
                let effect = self.device.CreateEffectGroup()?;
                effect.SetOpacity(&curves.ease((1.0, 0.0), steps)?)?;
                part.SetEffect(&effect)?;
            }
            let grows = curves.ease((1.0, GROWS), RING)?;
            self.size.SetScaleX(&grows)?;
            self.size.SetScaleY(&grows)?;
        }
        self.commit()?;
        Ok(Duration::from_secs_f64(seconds(RING.end)))
    }

    pub(crate) fn commit(&self) -> Result<()> {
        // SAFETY: a plain call.
        unsafe { self.device.Commit() }
    }
}

#[cfg(test)]
mod tests {
    use super::super::curve::share;
    use super::*;

    #[test]
    fn two_signs_are_never_seen_in_one_place() {
        for step in 0..RING.end {
            let (sign, disc) = (1.0 - share(&SAID, step), 1.0 - share(&RING, step));
            assert!(
                sign == 0.0 || disc == 1.0,
                "step {step}: {sign} over {disc}"
            );
        }
        assert_eq!(
            share(&GROUND, RING.end - 1),
            1.0,
            "nothing is left at the end"
        );
    }
}
