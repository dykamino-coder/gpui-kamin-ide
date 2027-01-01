//! KaminIDE patch: the canvas keeps the last frame; a new frame is drawn
//! only where its scene paints otherwise (`Scene::frame_damage`), or as the
//! last frame moved and redrawn within a few rectangles (`Scene::frame_shift`).
//!
//! The canvas (`canvas`) carries the damage since it was last drawn, every
//! back buffer the damage since it was last presented, both as a few
//! disjoint rectangles (`gpui::RectSet`): two small edits far apart cost their
//! own pixels. A frame adds its own to all of them and redraws the canvas only
//! within them; present copies the current buffer's from the canvas.
//!
//! Anything the scene does not describe forces a full frame: another size,
//! background or opaque backdrop colour, an atlas change that may alter the
//! pixels of a referenced tile, a sampled external texture whose change was
//! not reported as a rectangle (`external_damage.rs`), a frame that was
//! not compared with the one drawn last, or a failed draw.

use super::*;
use gpui::DamageRegion;
mod full_by;
use full_by::FullBy;

/// What the target holds apart from the damage: the inputs of a frame that
/// the scene comparison does not cover.
#[derive(Clone, Copy, PartialEq)]
struct Target {
    size: (u32, u32),
    background: WindowBackgroundAppearance,
    backdrop: Option<[u32; 4]>,
    epoch: u64,
}

#[derive(Default)]
pub(super) struct Retained {
    /// Frame number (`Scene::frame_damage`) and target inputs of the last
    /// scene whose damage was united into `pending`.
    last: Option<(u64, Target)>,
    /// Damage since the canvas was last drawn.
    pub(super) canvas: DamageRegion,
    /// Damage since each back buffer was last presented, by index.
    pub(super) pending: [DamageRegion; BUFFER_COUNT],
    /// Staging texture of frame capture, kept while the size is the same.
    pub(super) staging: Option<(u32, u32, ID3D11Texture2D)>,
    /// Scratch texture of a canvas move (`canvas`), kept while the size is the same.
    pub(super) scratch: Option<(u32, u32, ID3D11Texture2D)>,
    /// What the last drawn frame rasterized (`RasterReport`).
    pub(super) drawn: super::canvas::Drawn,
    /// How frame capture waits for the GPU (`gpu_wait`), kept with the device.
    pub(super) gpu_wait: super::gpu_wait::GpuWait,
    /// The frame rasterizer state with the scissor test on.
    scissor: Option<ID3D11RasterizerState>,
    /// A pass of this frame failed and was skipped: the frame is incomplete.
    pub(super) failed: bool,
    /// The group images kept in the group atlas between frames.
    pub(super) groups: group_cache::GroupCache,
    /// This frame continues the last one: `Some(true)` the same scene again,
    /// `Some(false)` compared with it (`Scene::group_base`).
    pub(super) chain: Option<(bool, u64)>,
    /// The same for the group images (`group_cache`): they hold no pixel of
    /// the target, so another target size, background or backdrop keeps them;
    /// only the atlas tiles they sample (`epoch`) and the scene comparison count.
    pub(super) group_chain: Option<(bool, u64)>,
    /// Atlas epoch and number of the last scene planned.
    group_last: Option<(u64, u64)>,
    /// Why the last planned frame would be drawn whole.
    pub(super) full_by: FullBy,
    /// Frames the swap chain took (`present`): which buffer comes next.
    pub(super) presents: usize,
    /// The first picture must belong to the current buffers.
    pub(super) target_start: usize,
}

/// How the current frame reaches the target.
#[derive(Debug)]
pub(super) enum Plan {
    /// The target and, when shown, the screen already hold this frame.
    Keep,
    /// Draw everything.
    Full,
    /// Draw within these disjoint rectangles only.
    Within(Vec<Region>),
    /// Move the canvas by `delta` (its pixels land at `copy`, x, y, w, h),
    /// then draw within the rectangles.
    Shift { delta: (i32, i32), copy: [u32; 4], redraw: Vec<Region> },
}

/// `GPUI_DAMAGE_REDRAW=0` draws every frame whole (comparison runs, fallback).
fn enabled() -> bool {
    static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ENABLED.get_or_init(|| std::env::var_os("GPUI_DAMAGE_REDRAW").is_none_or(|v| v != "0"))
}

/// `GPUI_DAMAGE_FULL=1` draws every frame whole but keeps the retained group
/// images (measuring the full-frame composite without the group renders).
fn force_full() -> bool {
    static FULL: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *FULL.get_or_init(|| std::env::var_os("GPUI_DAMAGE_FULL").is_some_and(|v| v == "1"))
}

impl DirectXRenderer {
    /// Buffer this frame presents: the flip-sequential chain hands them out in turn
    /// per present (D3D11 `GetCurrentBackBufferIndex` did not follow; stand audit).
    pub(super) fn buffer_slot(&self) -> Option<usize> {
        let chain = self.res().swap_chain.is_some();
        Some(if chain { self.retained.presents % BUFFER_COUNT } else { 0 })
    }

    /// Unite this frame's damage into every buffer and choose what to draw.
    pub(super) fn plan_frame(
        &mut self,
        scene: &Scene,
        background: WindowBackgroundAppearance,
    ) -> Plan {
        let (damage, base, id, size) = scene.frame_damage();
        let backdrop = backdrop::opaque_backdrop(scene, self.width, self.height);
        let target = Target {
            size: (self.width, self.height),
            background,
            backdrop: backdrop.map(|c| c.map(f32::to_bits)),
            epoch: self.atlas.epoch(),
        };
        let external = self.atlas.external_damage(scene);
        let comparable = id != 0 && size == target.size && external != SceneDamage::Unknown;
        self.retained.chain = match self.retained.last {
            Some((last, t)) if comparable && t == target && last == id => Some((true, id)),
            Some((last, t)) if comparable && t == target && last == base => Some((false, base)),
            _ => None,
        };
        let known = id != 0 && external != SceneDamage::Unknown;
        self.retained.group_chain = match self.retained.group_last {
            Some((epoch, last)) if known && epoch == target.epoch && last == id => Some((true, id)),
            Some((epoch, last)) if known && epoch == target.epoch && last == base => Some((false, base)),
            _ => None,
        };
        self.retained.group_last = Some((target.epoch, id));
        let frame = match self.retained.last {
            Some((last, t)) if comparable && t == target && last == id => SceneDamage::Unchanged,
            Some((last, t)) if comparable && t == target && last == base => damage,
            _ => SceneDamage::Unknown,
        };
        let retarget = self.retained.last.is_some_and(|(_, t)| t != target);
        self.retained.full_by = FullBy::of(external, retarget, damage, frame);
        let mut changed = match frame {
            SceneDamage::Rect { .. } => scene.frame_region(),
            frame => frame.into(),
        };
        changed.merge(&external.into());
        self.retained.last = Some((id, target));
        // The canvas held exactly the compared frame: a move of it is this one.
        let held_base =
            self.retained.canvas.is_unchanged() && self.retained.chain == Some((false, base));
        for held in std::iter::once(&mut self.retained.canvas).chain(&mut self.retained.pending) {
            held.merge(&changed);
        }
        if self.buffer_slot().is_none() || !enabled() {
            self.retained.full_by = FullBy::Disabled;
            self.forget_frames();
            return Plan::Full;
        }
        if force_full() {
            self.retained.full_by = FullBy::Disabled;
            return Plan::Full;
        }
        // The canvas holds this frame; the screen too unless the last present was dropped.
        if changed.is_unchanged() && !self.unpresented {
            return Plan::Keep;
        }
        if held_base
            && external == SceneDamage::Unchanged
            && let Some(shift) = scene.frame_shift()
        {
            let (w, h) = (self.width, self.height);
            let redraw = shift.redraw.iter().map(|&r| Region::of(r, w, h)).collect();
            return Plan::Shift { delta: shift.delta, copy: shift.copy, redraw };
        }
        match &self.retained.canvas {
            DamageRegion::Unknown => Plan::Full,
            DamageRegion::Known(set) if set.is_empty() => Plan::Keep,
            DamageRegion::Known(set) if set.nearly_full((self.width, self.height)) => {
                self.retained.full_by = FullBy::Region;
                Plan::Full
            }
            DamageRegion::Known(set) => Plan::Within(
                set.pixels()
                    .into_iter()
                    .map(|r| Region::of(r, self.width, self.height))
                    .collect(),
            ),
        }
    }

    /// The canvas now holds the frame.
    pub(super) fn frame_drawn(&mut self, plan: &Plan) {
        if std::mem::take(&mut self.retained.failed) {
            // An incomplete frame is not a base for the next one.
            self.forget_frames();
        } else if !matches!(plan, Plan::Keep) {
            self.retained.canvas = DamageRegion::unchanged();
        }
    }

    /// No buffer holds a known frame (resize, device loss, a failed or foreign draw).
    pub(super) fn forget_frames(&mut self) {
        self.forget_target();
        self.retained.group_last = None;
        self.retained.group_chain = None;
        self.retained.groups.valid.clear();
    }

    /// The target holds no known frame (resize); the group atlas keeps its
    /// images, which hold no pixel of the target (`group_chain`).
    pub(super) fn forget_target(&mut self) {
        self.retained.target_start = self.retained.presents;
        self.retained.last = None;
        self.retained.chain = None;
        self.retained.canvas = DamageRegion::Unknown;
        self.forget_buffers();
    }

    /// The back buffers hold no known frame (an occluded present); the canvas still does.
    pub(super) fn forget_buffers(&mut self) {
        self.retained.pending = Default::default();
    }

    /// The device is lost: drop its objects along with the kept frames.
    pub(super) fn reset_retained(&mut self) {
        self.forget_frames();
        self.retained.staging = None;
        self.retained.scratch = None;
        self.retained.gpu_wait = Default::default();
        self.retained.scissor = None;
        self.retained.groups.scrub = Default::default();
        self.retained.failed = false;
    }

    /// Switch the frame rasterizer to the scissor test on `region`; returns
    /// the state to restore.
    pub(super) fn begin_scissor(&mut self, region: Region) -> Result<ID3D11RasterizerState> {
        let device = self.dev().device.clone();
        let dc = self.dev().device_context.clone();
        let original = unsafe { dc.RSGetState()? };
        if self.retained.scissor.is_none() {
            let mut desc = D3D11_RASTERIZER_DESC::default();
            unsafe { original.GetDesc(&mut desc) };
            desc.ScissorEnable = true.into();
            unsafe { device.CreateRasterizerState(&desc, Some(&mut self.retained.scissor))? };
        }
        self.set_scissor(region);
        Ok(original)
    }

    /// The scissor test on `region` (after `begin_scissor` created its state).
    pub(super) fn set_scissor(&self, region: Region) {
        let rect = windows::Win32::Foundation::RECT {
            left: region.x as i32,
            top: region.y as i32,
            right: (region.x + region.width) as i32,
            bottom: (region.y + region.height) as i32,
        };
        let dc = &self.dev().device_context;
        unsafe {
            dc.RSSetState(self.retained.scissor.as_ref());
            dc.RSSetScissorRects(Some(&[rect]));
        }
    }
}
