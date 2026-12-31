//! KaminIDE patch: opaque pages whose flat ground gives way to the frame
//! (`gpui::SPRITE_KEYED`). They are drawn by a program and a blend of their own
//! over the polychrome instance buffer: each channel of the frame is kept by a
//! share of its own, which needs the second source of the output merger. Other
//! images pay nothing for it; the device objects are created with the first page.

use super::*;

pub(super) struct KeyedProgram {
    vertex: std::cell::OnceCell<ID3D11VertexShader>,
    fragment: std::cell::OnceCell<ID3D11PixelShader>,
    blend: std::cell::OnceCell<ID3D11BlendState>,
    pub(super) executable: String,
}

impl KeyedProgram {
    pub(super) fn new() -> Result<Self> {
        let raw = RawShaderBytes::new(ShaderModule::KeyedSprite, ShaderTarget::Fragment)?;
        Ok(Self {
            executable: super::shader_identity::executable(raw.as_bytes())?,
            vertex: std::cell::OnceCell::new(),
            fragment: std::cell::OnceCell::new(),
            blend: std::cell::OnceCell::new(),
        })
    }

    pub(super) fn get(
        &self,
        device: &ID3D11Device,
    ) -> Result<(&ID3D11VertexShader, &ID3D11PixelShader, &ID3D11BlendState)> {
        if self.vertex.get().is_none() {
            let raw = RawShaderBytes::new(ShaderModule::KeyedSprite, ShaderTarget::Vertex)?;
            let _ = self.vertex.set(create_vertex_shader(device, raw.as_bytes())?);
        }
        if self.fragment.get().is_none() {
            let raw = RawShaderBytes::new(ShaderModule::KeyedSprite, ShaderTarget::Fragment)?;
            let _ = self.fragment.set(create_fragment_shader(device, raw.as_bytes())?);
        }
        if self.blend.get().is_none() {
            let _ = self.blend.set(create_blend(device)?);
        }
        Ok((
            self.vertex.get().expect("set above"),
            self.fragment.get().expect("set above"),
            self.blend.get().expect("set above"),
        ))
    }
}

/// `frame = page + frame * kept`, channel by channel.
fn create_blend(device: &ID3D11Device) -> Result<ID3D11BlendState> {
    let mut desc = D3D11_BLEND_DESC::default();
    desc.RenderTarget[0].BlendEnable = true.into();
    desc.RenderTarget[0].BlendOp = D3D11_BLEND_OP_ADD;
    desc.RenderTarget[0].BlendOpAlpha = D3D11_BLEND_OP_ADD;
    desc.RenderTarget[0].SrcBlend = D3D11_BLEND_ONE;
    desc.RenderTarget[0].DestBlend = D3D11_BLEND_SRC1_COLOR;
    desc.RenderTarget[0].SrcBlendAlpha = D3D11_BLEND_ONE;
    desc.RenderTarget[0].DestBlendAlpha = D3D11_BLEND_SRC1_ALPHA;
    desc.RenderTarget[0].RenderTargetWriteMask = D3D11_COLOR_WRITE_ENABLE_ALL.0 as u8;
    let mut state = None;
    unsafe { device.CreateBlendState(&desc, Some(&mut state))? };
    state.context("keyed sprite blend state")
}

/// Maximal runs of `sprites` (instances `first..`) of one program, in paint
/// order: `(keyed, first_instance, count)`.
pub(super) fn program_runs(
    sprites: &[PolychromeSprite],
    first: usize,
) -> impl Iterator<Item = (bool, usize, usize)> + '_ {
    let keyed = |s: &PolychromeSprite| s.pad & gpui::SPRITE_KEYED != 0;
    let mut at = first;
    sprites.chunk_by(move |a, b| keyed(a) == keyed(b)).map(move |run| {
        let start = at;
        at += run.len();
        (keyed(&run[0]), start, run.len())
    })
}
