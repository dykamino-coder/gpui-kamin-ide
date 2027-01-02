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
    pub(super) surfaces: IDCompositionSurfaceFactory,
    pub(super) context: ID3D11DeviceContext,
    pub(crate) root: IDCompositionVisual,
    pub(super) whole: IDCompositionEffectGroup,
    pub(super) grows: IDCompositionScaleTransform,
    /// The ground of the window and the cross: gone before the ring.
    pub(super) behind: IDCompositionEffectGroup,
    /// Cut where something of the window is worth more.
    pub(super) stage: IDCompositionVisual,
    /// Its floors stand around its middle.
    pub(super) ring: IDCompositionVisual,
    pub(super) size: IDCompositionScaleTransform,
    /// One over another: the disc, the words, the arc, the haze and the sign.
    /// Each holds the layer of both states.
    pub(super) floors: [IDCompositionVisual; 5],
    pub(super) loads: Vec<IDCompositionEffectGroup>,
    pub(super) ready: Vec<IDCompositionEffectGroup>,
    words: Vec<(usize, IDCompositionVisual)>,
    /// How far the sign is from the middle while there are words.
    pub(super) down: f32,
    pub(super) window: (u32, u32),
    pub(super) moves: bool,
}

const DISC: usize = 0;
pub(super) const WORDS: usize = 1;
const ARC: usize = 2;
const HAZE: usize = 3;
pub(super) const SIGN: usize = 4;

/// From nothing to the whole ring.
const LIGHTS: f64 = 0.5;

impl Tree {
    /// The pictures are made with `d3d` and gone with the tree. `since`: seconds
    /// since the first picture of this launch.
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
            let stage = device.CreateVisual()?;
            let ring = device.CreateVisual()?;
            for (under, part) in [(&root, &back), (&stage, &ring)] {
                part.SetOffsetX2((window.0 / 2) as f32)?;
                part.SetOffsetY2((window.1 / 2) as f32)?;
                over(under, part)?;
            }
            over(&root, &stage)?;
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
                surfaces: (device.cast::<IDCompositionDevice2>()?).CreateSurfaceFactory(d3d)?,
                context: d3d.GetImmediateContext()?,
                root,
                whole,
                grows,
                behind: gone,
                stage,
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
            // It is still: one that moves is a whole window for every frame.
            over(&back, &it.soft(ground, Vec::new())?)?;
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
}
