//! KaminIDE patch: the GPU copy of the thread's curve table (`gpui::CurveId`).
//!
//! A primitive names the rounded clip of the boxes it lies in by the id of
//! its curve node (4 bytes), as a Blink paint chunk names its clip node and a
//! WebRender primitive its clip chain: the curves themselves live once, in a
//! table every scene of the thread shares. The renderer keeps one structured
//! buffer of it at `t8` (`corner_clips` in shaders.hlsl), uploaded whole when
//! the table's version changed (a box's curve made or freed), so a frame
//! whose curves are the last frame's uploads nothing.

use super::*;

/// The table's buffer, its view, capacity in curves and the version uploaded.
pub(super) struct CornerClipBuffer {
    buffer: ID3D11Buffer,
    view: Option<ID3D11ShaderResourceView>,
    capacity: usize,
    used: usize,
    version: u64,
}

/// The shader register of the table (`corner_clips`).
const CORNER_CLIPS_SLOT: u32 = 8;

impl DirectXRenderer {
    /// Upload the curve table if it changed since the last upload, and bind
    /// it for every pixel program of the frame.
    pub(super) fn bind_corner_clips(&mut self) -> Result<()> {
        let (device, dc) = (self.dev().device.clone(), self.dev().device_context.clone());
        let mut held = self.corner_clips.take();
        gpui::with_corner_clips(|version, clips| -> Result<()> {
            let stride = std::mem::size_of::<gpui::CornerClip>();
            if held.as_ref().is_some_and(|b| b.version == version && b.used == clips.len()) {
                return Ok(());
            }
            anyhow::ensure!(clips.len() * stride <= MAX_INSTANCE_BUFFER_SIZE, "curve table exceeds instance limit");
            if held.as_ref().is_none_or(|b| b.capacity < clips.len()) {
                let capacity = clips.len().max(1).next_power_of_two().min(MAX_INSTANCE_BUFFER_SIZE / stride);
                let buffer = create_buffer(&device, stride, capacity)?;
                let view = create_buffer_view(&device, &buffer)?;
                held = Some(CornerClipBuffer { buffer, view, capacity, used: 0, version: 0 });
            }
            let b = held.as_mut().expect("made above");
            if !clips.is_empty() {
                update_buffer(&dc, &b.buffer, clips)?;
            }
            (b.used, b.version) = (clips.len(), version);
            Ok(())
        })?;
        let view = held.as_ref().and_then(|b| b.view.clone());
        unsafe { dc.PSSetShaderResources(CORNER_CLIPS_SLOT, Some(&[view])) };
        self.corner_clips = held;
        Ok(())
    }

    /// GPU memory of the table (`gpu_memory`).
    pub(super) fn corner_clips_memory(&self, sink: &mut dyn FnMut(&'static str, u64, u64)) {
        if let Some(b) = &self.corner_clips {
            let stride = std::mem::size_of::<gpui::CornerClip>() as u64;
            sink("gpu/corner_clips", b.capacity as u64 * stride, b.used as u64 * stride);
        }
    }
}
