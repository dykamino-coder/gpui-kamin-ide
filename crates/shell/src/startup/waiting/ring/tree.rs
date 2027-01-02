//! The layers as visuals of DirectComposition.

use super::art::{Layer, State};
use super::curve::Curves;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::DirectComposition::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::core::{Interface as _, Result};

pub(crate) struct Tree {
    device: IDCompositionDevice,
    context: ID3D11DeviceContext,
    pub(crate) root: IDCompositionVisual,
    /// One over another: the ground, the disc, the words, the arc, the haze and
    /// the sign.
    /// Each holds the layer of both states around the middle of the window.
    floors: [IDCompositionVisual; 6],
    whole: IDCompositionEffectGroup,
    grows: IDCompositionScaleTransform,
    loads: Vec<IDCompositionEffectGroup>,
    ready: Vec<IDCompositionEffectGroup>,
    words: Vec<(usize, IDCompositionVisual)>,
    window: (u32, u32),
    moves: bool,
}

const GROUND: usize = 0;
const DISC: usize = 1;
const WORDS: usize = 2;
const ARC: usize = 3;
const HAZE: usize = 4;
const SIGN: usize = 5;

/// From nothing to the whole ring.
const LIGHTS: f64 = 0.5;
/// The green answer, and when the picture begins to leave after it.
const GREEN: f64 = 0.14;
const STAYS: f64 = 0.16;
const LEAVES: f64 = 0.32;

impl Tree {
    /// `since`: seconds since the first picture of this launch.
    pub(crate) fn new(
        device: &IDCompositionDevice,
        d3d: &ID3D11Device,
        window: (u32, u32),
        state: &State,
        since: f64,
        moves: bool,
    ) -> Result<Self> {
        // SAFETY: plain calls on live objects of this device.
        unsafe {
            let root = device.CreateVisual()?;
            let whole = device.CreateEffectGroup()?;
            let grows = device.CreateScaleTransform()?;
            let (x, y) = (window.0 as f32 / 2.0, window.1 as f32 / 2.0);
            grows.SetCenterX2(x)?;
            grows.SetCenterY2(y)?;
            root.SetTransform(&grows)?;
            root.SetEffect(&whole)?;
            let mut floors = Vec::new();
            for _ in 0..6 {
                let floor = device.CreateVisual()?;
                floor.SetOffsetX2(x.floor())?;
                floor.SetOffsetY2(y.floor())?;
                over(&root, &floor)?;
                floors.push(floor);
            }
            let mut it = Self {
                device: device.clone(),
                context: d3d.GetImmediateContext()?,
                root,
                floors: floors.try_into().ok().expect("six"),
                whole,
                grows,
                loads: Vec::new(),
                ready: Vec::new(),
                words: Vec::new(),
                window,
                moves,
            };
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
            (GROUND, &state.ground, 0.0),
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
        let curves = Curves {
            device: &self.device,
            since,
        };
        // SAFETY: plain calls on live objects of one device.
        unsafe {
            let visual = self.picture(layer)?;
            let (w, h) = (
                layer.size.0 as f32 * layer.scale.0,
                layer.size.1 as f32 * layer.scale.1,
            );
            let scale = self.device.CreateScaleTransform()?;
            scale.SetScaleX2(layer.scale.0)?;
            scale.SetScaleY2(layer.scale.1)?;
            let mut steps: Vec<Option<IDCompositionTransform>> = vec![Some(scale.cast()?)];
            if self.moves && floor == GROUND {
                let turns = self.device.CreateRotateTransform()?;
                turns.SetCenterX2(w / 2.0)?;
                turns.SetCenterY2(h / 2.0)?;
                turns.SetAngle(&curves.sway(-4.0, 6.0, 38.0)?)?;
                let goes = self.device.CreateTranslateTransform()?;
                let (x, y) = (self.window.0 as f32, self.window.1 as f32);
                goes.SetOffsetX(&curves.sway(-0.04 * x, 0.05 * x, 26.0)?)?;
                goes.SetOffsetY(&curves.sway(-0.03 * y, 0.04 * y, 34.0)?)?;
                steps.extend([Some(turns.cast()?), Some(goes.cast()?)]);
            }
            if self.moves && floor == HAZE {
                let turns = self.device.CreateRotateTransform()?;
                turns.SetCenterX2(w / 2.0)?;
                turns.SetCenterY2(h / 2.0)?;
                turns.SetAngle(&curves.turn(turn)?)?;
                steps.push(Some(turns.cast()?));
            }
            let all = self.device.CreateTransformGroup(&steps)?;
            visual.SetTransform(&all)?;
            visual.SetOffsetX2((layer.middle.0 - w / 2.0).round())?;
            visual.SetOffsetY2((layer.middle.1 - h / 2.0).round())?;
            if floor != ARC {
                visual.SetBitmapInterpolationMode(DCOMPOSITION_BITMAP_INTERPOLATION_MODE_LINEAR)?;
            }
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

    fn picture(&self, layer: &Layer) -> Result<IDCompositionVisual> {
        let (w, h) = layer.size;
        // SAFETY: the pixels cover the whole surface and outlive the copy.
        unsafe {
            let surface = self.device.CreateSurface(
                w,
                h,
                DXGI_FORMAT_B8G8R8A8_UNORM,
                DXGI_ALPHA_MODE_PREMULTIPLIED,
            )?;
            let mut at = Default::default();
            let texture: ID3D11Texture2D = surface.BeginDraw(None, &mut at)?;
            let place = D3D11_BOX {
                left: at.x as u32,
                top: at.y as u32,
                right: at.x as u32 + w,
                bottom: at.y as u32 + h,
                front: 0,
                back: 1,
            };
            self.context.UpdateSubresource(
                &texture,
                0,
                Some(&place),
                layer.pixels.as_ptr().cast(),
                w * 4,
                0,
            );
            drop(texture);
            surface.EndDraw()?;
            let visual = self.device.CreateVisual()?;
            visual.SetContent(&surface)?;
            Ok(visual)
        }
    }

    /// The words, below the haze, and the signs above it. Instead of those before.
    pub(crate) fn say(&mut self, words: &Layer, signs: &[Layer]) -> Result<()> {
        for (floor, before) in std::mem::take(&mut self.words) {
            // SAFETY: added to this floor below.
            unsafe { self.floors[floor].RemoveVisual(&before)? };
        }
        let signs = signs.iter().map(|sign| (SIGN, sign));
        for (floor, layer) in std::iter::once((WORDS, words)).chain(signs) {
            let visual = self.picture(layer)?;
            let (w, h) = (layer.size.0 as f32, layer.size.1 as f32);
            // SAFETY: plain calls on live objects of this device.
            unsafe {
                visual.SetOffsetX2((layer.middle.0 - w / 2.0).round())?;
                visual.SetOffsetY2((layer.middle.1 - h / 2.0).round())?;
            }
            over(&self.floors[floor], &visual)?;
            self.words.push((floor, visual));
        }
        Ok(())
    }

    pub(crate) fn commit(&self) -> Result<()> {
        // SAFETY: a plain call.
        unsafe { self.device.Commit() }
    }

    /// The green answer, then the picture dissolves. Seconds until it is gone.
    pub(crate) fn leave(&self, ready: bool) -> Result<f64> {
        if !self.moves {
            return Ok(0.0);
        }
        let curves = Curves {
            device: &self.device,
            since: 0.0,
        };
        let begin = if ready { STAYS } else { 0.0 };
        // SAFETY: plain calls on live objects of this device.
        unsafe {
            if ready {
                for effect in &self.ready {
                    effect.SetOpacity(&curves.ease((0.0, 1.0), 0.0, GREEN)?)?;
                }
                // The ground stays below the green one: no light shines through.
                for effect in self.loads.iter().skip(1) {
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

/// Above all that is in `under` already.
fn over(under: &IDCompositionVisual, visual: &IDCompositionVisual) -> Result<()> {
    // SAFETY: both belong to one device. Without a neighbour `false` puts the
    // visual in front of the others.
    unsafe { under.AddVisual(visual, false, None) }
}
