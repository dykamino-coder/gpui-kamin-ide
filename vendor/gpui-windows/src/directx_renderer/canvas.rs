//! KaminIDE patch: the frame is drawn into a kept canvas texture, and the
//! swap chain's back buffer receives a copy of what changed.
//!
//! The canvas always holds the frame drawn last, whatever the swap chain did
//! with its buffers (flip model hands them out in turn, an occluded window
//! drops them). So a scroll step can move the last frame's pixels inside it
//! (`Scene::frame_shift`): two copies through a scratch texture, as a copy
//! within one resource must not overlap, then a raster of the rectangles the
//! move does not explain. GPU and WARP run the same commands; on WARP the move
//! is a memory copy where a raster of the window cost its whole area.
//! Present copies a buffer's accumulated damage from the canvas into it
//! (`Retained::pending`), and frame capture reads the canvas itself.

use super::*;
use gpui::DamageRegion;

/// What a frame drew into the canvas, for `--why` (`RasterReport`).
#[derive(Clone, Default)]
pub(super) struct Drawn {
    pub(super) plan: &'static str,
    /// Why a whole frame was drawn (`FullBy`).
    pub(super) full_by: Option<&'static str>,
    /// Why a scroll step was not drawn as a move (`Scene::frame_shift_miss`).
    pub(super) shift_miss: Option<&'static str>,
    /// What the comparison with the last frame found (`Scene::frame_shift_stats`).
    pub(super) shift_stats: Option<gpui::ShiftStats>,
    pub(super) delta: Option<(i32, i32)>,
    pub(super) moved_px: u64,
    pub(super) rects: Vec<[u32; 4]>,
}

impl Region {
    /// From `[x, y, width, height]`, cut to a `w`×`h` target (at least a pixel).
    pub(super) fn of(r: [u32; 4], w: u32, h: u32) -> Self {
        let (x, y) = (r[0].min(w.saturating_sub(1)), r[1].min(h.saturating_sub(1)));
        Self {
            x,
            y,
            width: r[2].min(w - x).max(1),
            height: r[3].min(h - y).max(1),
        }
    }
}

impl DirectXRenderer {
    /// The scratch texture of a move, created once per size.
    fn shift_scratch(&mut self) -> Result<ID3D11Texture2D> {
        let (w, h) = (self.width, self.height);
        if let Some((sw, sh, texture)) = &self.retained.scratch
            && (*sw, *sh) == (w, h)
        {
            return Ok(texture.clone());
        }
        let mut desc = offscreen_target_desc(w, h);
        desc.BindFlags = D3D11_BIND_SHADER_RESOURCE.0 as u32;
        let mut texture = None;
        unsafe {
            self.dev()
                .device
                .CreateTexture2D(&desc, None, Some(&mut texture))?
        };
        let texture = texture.context("shift scratch texture")?;
        self.retained.scratch = Some((w, h, texture.clone()));
        Ok(texture)
    }

    /// Move the canvas by `delta`: its pixels land at `copy` (x, y, w, h).
    pub(super) fn move_canvas(&mut self, delta: (i32, i32), copy: [u32; 4]) -> Result<()> {
        // A frame compared in place keeps its pixels where they are.
        if delta == (0, 0) {
            return Ok(());
        }
        let scratch = self.shift_scratch()?;
        let canvas = self
            .res()
            .render_target
            .clone()
            .context("render target missing")?;
        let ctx = self.dev().device_context.clone();
        let (left, top) = (copy[0] as i32 - delta.0, copy[1] as i32 - delta.1);
        anyhow::ensure!(left >= 0 && top >= 0, "move source outside the canvas");
        let from = D3D11_BOX {
            left: left as u32,
            top: top as u32,
            front: 0,
            right: left as u32 + copy[2],
            bottom: top as u32 + copy[3],
            back: 1,
        };
        let back = D3D11_BOX {
            left: 0,
            top: 0,
            front: 0,
            right: copy[2],
            bottom: copy[3],
            back: 1,
        };
        unsafe {
            ctx.CopySubresourceRegion(&scratch, 0, 0, 0, 0, &canvas, 0, Some(&from));
            ctx.CopySubresourceRegion(&canvas, 0, copy[0], copy[1], 0, &scratch, 0, Some(&back));
        }
        Ok(())
    }

    /// Copy what the current back buffer lacks from the canvas into it; the
    /// rectangles copied (x, y, width, height), the whole target when unknown,
    /// none when it lacks nothing. Every pixel outside them is the frame the
    /// buffer showed, so they hold what this present changes (dirty rects).
    /// The buffer owes them until a present takes it (`presented`): a refused
    /// one showed nothing, and the next has to name them again.
    pub(super) fn copy_to_back_buffer(&mut self) -> Result<Vec<[u32; 4]>> {
        let Some(back) = self.res().back_buffer.clone() else {
            return Ok(Vec::new());
        };
        let Some(slot) = self.buffer_slot() else {
            return Ok(Vec::new());
        };
        let canvas = self
            .res()
            .render_target
            .clone()
            .context("render target missing")?;
        let ctx = self.dev().device_context.clone();
        let (w, h) = (self.width, self.height);
        let rects = match &self.retained.pending[slot] {
            DamageRegion::Unknown => vec![[0, 0, w, h]],
            DamageRegion::Known(set) if set.nearly_full((w, h)) => vec![[0, 0, w, h]],
            DamageRegion::Known(set) => set.within((w, h)).pixels(),
        };
        if rects == [[0, 0, w, h]] {
            unsafe { ctx.CopyResource(&back, &canvas) };
            return Ok(rects);
        }
        for &[x, y, width, height] in &rects {
            let b = D3D11_BOX {
                left: x,
                top: y,
                front: 0,
                right: x + width,
                bottom: y + height,
                back: 1,
            };
            unsafe { ctx.CopySubresourceRegion(&back, 0, x, y, 0, &canvas, 0, Some(&b)) };
        }
        Ok(rects)
    }

    /// What the swap chain made of the present of this frame.
    pub(super) fn presented(&mut self, result: windows::core::HRESULT, marker: u64) -> Result<()> {
        let shown = present_gate::frame_shown(result)?;
        if shown {
            // KaminIDE patch: A successful retry also confirms the frame marker.
            crate::presentation::submitted(self.hwnd.0 as isize, result, marker);
            if let Some(slot) = self.buffer_slot() {
                self.retained.pending[slot] = DamageRegion::unchanged();
            }
            // The next frame draws into the next buffer.
            self.retained.presents = self.retained.presents.wrapping_add(1);
            // The queued frame will signal the gate again; a dropped one
            // keeps the count it took for the next attempt.
            if let Some(gate) = &self.res().frame_gate {
                gate.spend();
            }
        } else {
            self.drop_frame();
        }
        if result == windows::Win32::Foundation::DXGI_STATUS_OCCLUDED {
            // Whether the chain took a buffer is unknown; the canvas still
            // holds the frame.
            self.forget_buffers();
        }
        self.unpresented = !shown;
        Ok(())
    }
}
