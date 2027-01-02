//! The layers as visuals of DirectComposition.

use super::art::State;
use super::curve::Curves;
use super::lay::over;
use super::layer::Layer;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::DirectComposition::*;
use windows::core::{Interface as _, Result};

pub(crate) struct Tree {
    pub(super) device: IDCompositionDevice,
    pub(super) context: ID3D11DeviceContext,
    pub(crate) root: IDCompositionVisual,
    whole: IDCompositionEffectGroup,
    grows: IDCompositionScaleTransform,
    /// The ground of the window and the cross: gone before the ring.
    behind: IDCompositionEffectGroup,
    /// Its floors stand around its middle.
    ring: IDCompositionVisual,
    size: IDCompositionScaleTransform,
    /// One over another: the disc, the words, the arc, the haze and the sign.
    /// Each holds the layer of both states.
    floors: [IDCompositionVisual; 5],
    loads: Vec<IDCompositionEffectGroup>,
    ready: Vec<IDCompositionEffectGroup>,
    words: Vec<(usize, IDCompositionVisual)>,
    /// How far the sign is from the middle while there are words.
    down: f32,
    pub(super) window: (u32, u32),
    pub(super) moves: bool,
}

const DISC: usize = 0;
const WORDS: usize = 1;
const ARC: usize = 2;
const HAZE: usize = 3;
const SIGN: usize = 4;

/// From nothing to the whole ring.
const LIGHTS: f64 = 0.5;
/// The ground opens the window, and the ring goes to its place in it.
const OPENS: f64 = 0.3;
const GOES: f64 = 0.5;
/// The green answer, and when the ring begins to leave after it.
const GREEN: f64 = 0.14;
const STAYS: f64 = 0.16;
const LEAVES: f64 = 0.32;

impl Tree {
    /// `since`: seconds since the first picture of this launch.
    pub(crate) fn new(
        device: &IDCompositionDevice,
        d3d: &ID3D11Device,
        window: (u32, u32),
        behind: &[Layer; 2],
        state: &State,
        since: f64,
        moves: bool,
    ) -> Result<Self> {
        // SAFETY: plain calls on live objects of this device.
        unsafe {
            let root = device.CreateVisual()?;
            let whole = device.CreateEffectGroup()?;
            let grows = device.CreateScaleTransform()?;
            root.SetTransform(&grows)?;
            root.SetEffect(&whole)?;
            let back = device.CreateVisual()?;
            let ring = device.CreateVisual()?;
            for part in [&back, &ring] {
                part.SetOffsetX2((window.0 / 2) as f32)?;
                part.SetOffsetY2((window.1 / 2) as f32)?;
                over(&root, part)?;
            }
            let gone = device.CreateEffectGroup()?;
            back.SetEffect(&gone)?;
            let size = device.CreateScaleTransform()?;
            ring.SetTransform(&size)?;
            let mut floors = Vec::new();
            for _ in 0..5 {
                let floor = device.CreateVisual()?;
                over(&ring, &floor)?;
                floors.push(floor);
            }
            let mut it = Self {
                device: device.clone(),
                context: d3d.GetImmediateContext()?,
                root,
                whole,
                grows,
                behind: gone,
                ring,
                size,
                floors: floors.try_into().ok().expect("five"),
                loads: Vec::new(),
                ready: Vec::new(),
                words: Vec::new(),
                down: 0.0,
                window,
                moves,
            };
            let [ground, cross] = behind;
            it.ground(&back, ground, since)?;
            over(&back, &it.still(cross)?)?;
            it.loads = it.state(state, since, None)?;
            Ok(it)
        }
    }

    /// The green layers, not seen before [`Self::leave`].
    pub(crate) fn prepare_ready(&mut self, state: &State, since: f64) -> Result<()> {
        self.ready = self.state(state, since, Some(0.0))?;
        Ok(())
    }

    fn state(
        &self,
        state: &State,
        since: f64,
        opacity: Option<f32>,
    ) -> Result<Vec<IDCompositionEffectGroup>> {
        let [one, two] = &state.smoke;
        [
            (DISC, &state.base, 0.0),
            (ARC, &state.arc, 0.0),
            // Seconds for a turn, less than zero against the clock.
            (HAZE, one, 17.0),
            (HAZE, two, -29.0),
        ]
        .into_iter()
        .map(|(floor, layer, turn)| self.layer(floor, layer, turn, since, opacity))
        .collect()
    }

    fn layer(
        &self,
        floor: usize,
        layer: &Layer,
        turn: f32,
        since: f64,
        opacity: Option<f32>,
    ) -> Result<IDCompositionEffectGroup> {
        let curves = self.curves(since);
        // SAFETY: plain calls on live objects of one device.
        unsafe {
            let mut steps = Vec::new();
            if self.moves && floor == HAZE {
                let turns = self.around(layer)?;
                turns.SetAngle(&curves.turn(turn)?)?;
                steps.push(Some(turns.cast()?));
            }
            let visual = self.soft(layer, steps)?;
            let effect = self.device.CreateEffectGroup()?;
            match (opacity, floor) {
                (Some(opacity), _) => effect.SetOpacity2(opacity)?,
                (None, ARC | HAZE) if self.moves => {
                    effect.SetOpacity(&curves.ease((0.0, 1.0), 0.06, LIGHTS)?)?
                }
                _ => effect.SetOpacity2(1.0)?,
            }
            visual.SetEffect(&effect)?;
            over(&self.floors[floor], &visual)?;
            Ok(effect)
        }
    }

    pub(super) fn curves(&self, since: f64) -> Curves<'_> {
        Curves {
            device: &self.device,
            since,
        }
    }

    /// The words, below the haze, and the sign above it. Instead of those before.
    pub(crate) fn say(&mut self, words: &Layer, sign: Option<&Layer>) -> Result<()> {
        for (floor, before) in std::mem::take(&mut self.words) {
            // SAFETY: added to this floor below.
            unsafe { self.floors[floor].RemoveVisual(&before)? };
        }
        let sign = sign.map(|sign| (SIGN, sign));
        self.down = sign.map_or(0.0, |(_, sign)| sign.middle.1);
        for (floor, layer) in std::iter::once((WORDS, words)).chain(sign) {
            let visual = self.still(layer)?;
            over(&self.floors[floor], &visual)?;
            self.words.push((floor, visual));
        }
        Ok(())
    }

    pub(crate) fn commit(&self) -> Result<()> {
        // SAFETY: a plain call.
        unsafe { self.device.Commit() }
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
