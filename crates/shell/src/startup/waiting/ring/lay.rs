//! How a layer becomes a visual.

use super::layer::Layer;
use super::tree::Tree;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::DirectComposition::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::core::{Interface as _, Result};

impl Tree {
    /// It drifts below the ring.
    pub(super) fn ground(
        &self,
        back: &IDCompositionVisual,
        layer: &Layer,
        since: f64,
    ) -> Result<()> {
        let curves = self.curves(since);
        // SAFETY: plain calls on live objects of one device.
        unsafe {
            let mut steps = Vec::new();
            if self.moves {
                let turns = self.around(layer)?;
                turns.SetAngle(&curves.sway(-4.0, 6.0, 38.0)?)?;
                let goes = self.device.CreateTranslateTransform()?;
                let (x, y) = (self.window.0 as f32, self.window.1 as f32);
                goes.SetOffsetX(&curves.sway(-0.04 * x, 0.05 * x, 26.0)?)?;
                goes.SetOffsetY(&curves.sway(-0.03 * y, 0.04 * y, 34.0)?)?;
                steps.extend([Some(turns.cast()?), Some(goes.cast()?)]);
            }
            over(back, &self.soft(layer, steps)?)
        }
    }

    /// Turns around the middle of the layer.
    pub(super) fn around(&self, layer: &Layer) -> Result<IDCompositionRotateTransform> {
        let (w, h) = layer.seen();
        // SAFETY: plain calls on live objects of this device.
        unsafe {
            let turns = self.device.CreateRotateTransform()?;
            turns.SetCenterX2(w / 2.0)?;
            turns.SetCenterY2(h / 2.0)?;
            Ok(turns)
        }
    }

    /// A layer that is enlarged, and then goes through `steps`.
    pub(super) fn soft(
        &self,
        layer: &Layer,
        steps: Vec<Option<IDCompositionTransform>>,
    ) -> Result<IDCompositionVisual> {
        let visual = self.still(layer)?;
        // SAFETY: plain calls on live objects of this device.
        unsafe {
            let scale = self.device.CreateScaleTransform()?;
            scale.SetScaleX2(layer.scale.0)?;
            scale.SetScaleY2(layer.scale.1)?;
            let mut all = vec![Some(scale.cast()?)];
            all.extend(steps);
            visual.SetTransform(&self.device.CreateTransformGroup(&all)?)?;
        }
        Ok(visual)
    }

    /// A layer in its place, on whole pixels.
    pub(super) fn still(&self, layer: &Layer) -> Result<IDCompositionVisual> {
        let visual = self.picture(layer)?;
        let (w, h) = layer.seen();
        // SAFETY: plain calls on a live object.
        unsafe {
            visual.SetOffsetX2((layer.middle.0 - w / 2.0).round())?;
            visual.SetOffsetY2((layer.middle.1 - h / 2.0).round())?;
            visual.SetBitmapInterpolationMode(DCOMPOSITION_BITMAP_INTERPOLATION_MODE_LINEAR)?;
        }
        Ok(visual)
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
}

/// Above all that is in `under` already.
pub(super) fn over(under: &IDCompositionVisual, visual: &IDCompositionVisual) -> Result<()> {
    // SAFETY: both belong to one device. Without a neighbour `false` puts the
    // visual in front of the others.
    unsafe { under.AddVisual(visual, false, None) }
}
