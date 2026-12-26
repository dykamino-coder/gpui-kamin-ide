//! Windows text shaping, font selection and glyph rasterization through DirectWrite.

mod blank_runs;
mod css_weight;
mod fallbacks;
mod size_adjust;
mod variations;

use std::{
    borrow::Cow,
    ffi::{c_uint, c_void},
    mem::ManuallyDrop,
};

use anyhow::{Context, Result};
use collections::HashMap;
use gpui_util::{ResultExt, maybe};
use parking_lot::{RwLock, RwLockUpgradableReadGuard};
use windows::{
    Win32::{
        Foundation::*,
        Globalization::GetUserDefaultLocaleName,
        Graphics::{
            Direct3D::D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP, Direct3D11::*, DirectWrite::*,
            Dxgi::Common::*, Gdi::LOGFONTW,
        },
        System::SystemServices::LOCALE_NAME_MAX_LENGTH,
        UI::WindowsAndMessaging::*,
    },
    core::*,
};
use windows_numerics::Vector2;

use crate::*;
use gpui::*;

#[derive(Debug)]
struct FontInfo {
    font_family_h: HSTRING,
    font_face: IDWriteFontFace3,
    features: IDWriteTypography,
    fallbacks: Option<IDWriteFontFallback>,
    scoped_fallbacks: Option<IDWriteFontFallback>,
    fallback_key: Option<FontFallbacks>,
    /// KaminIDE patch: возможность `vert` запрошена — глифы стоячего
    /// вертикального письма. Продвижение такого прогона берётся из
    /// ВЕРТИКАЛЬНЫХ метрик глифа (vmtx подставленного глифа), как того
    /// требует css-writing-modes-3 §7.3: «In vertical typographic mode,
    /// fonts are used with their vertical metrics».
    vert_advance: bool,
    /// KaminIDE patch: физическая грань (PostScript-имя) — у синтетических
    /// bold/oblique она та же, что у исходной: ID глифов совпадают.
    face_key: String,
    /// KaminIDE patch: запрошенные возможности OpenType — ключ шейпинга.
    features_key: String,
    /// KaminIDE patch: the face is the Ahem test font. Its glyphs are
    /// rectangles on the em grid (CSS WG test font), meant to coincide with
    /// boxes of the same geometry; they are rasterized bi-level (see
    /// `create_glyph_run_analysis`).
    pixel_exact: bool,
    /// Коллекция, из которой взята грань (upstream; заменяет прежний `is_system_font`).
    font_collection: IDWriteFontCollection1,
    /// KaminIDE patch: вес для раскладки, когда грань выбрана по CSS
    /// (`css_weight`); иначе — вес самой грани.
    layout_weight: Option<DWRITE_FONT_WEIGHT>,
}

/// KaminIDE patch: supersampling factor of `pixel_exact` glyphs. A multiple
/// of `SUBPIXEL_VARIANTS_X`, so every quantized glyph origin is a whole pixel
/// of the supersampled grid.
const EXACT_SUPERSAMPLE: i32 = 8;

pub(crate) struct DirectWriteTextSystem {
    components: DirectWriteComponents,
    state: RwLock<DirectWriteState>,
}

struct DirectWriteComponents {
    locale: HSTRING,
    factory: IDWriteFactory5,
    in_memory_loader: IDWriteInMemoryFontFileLoader,
    builder: IDWriteFontSetBuilder1,
    text_renderer: TextRendererWrapper,
    system_ui_font_name: SharedString,
    system_subpixel_rendering: bool,
}

impl Drop for DirectWriteComponents {
    fn drop(&mut self) {
        unsafe {
            let _ = self
                .factory
                .UnregisterFontFileLoader(&self.in_memory_loader);
        }
    }
}

struct GPUState {
    device: ID3D11Device,
    device_context: ID3D11DeviceContext,
    sampler: Option<ID3D11SamplerState>,
    blend_state: ID3D11BlendState,
    vertex_shader: ID3D11VertexShader,
    pixel_shader: ID3D11PixelShader,
}

struct DirectWriteState {
    /// Used to rasterize color glyphs. `None` while the platform is headless: shaping and
    /// layout don't need a GPU, and nothing is drawn.
    gpu_state: Option<GPUState>,
    system_font_collection: IDWriteFontCollection1,
    custom_font_collection: IDWriteFontCollection1,
    fonts: Vec<FontInfo>,
    font_to_font_id: HashMap<Font, FontId>,
    /// KaminIDE patch: keyed by the face's COM address, so each entry retains
    /// its face. A fallback face DirectWrite served and then released could
    /// otherwise be freed and its address reused by another face (say the bold
    /// of the same family), which would inherit the stale FontId: the
    /// glyph run is then rendered with the wrong face, per process.
    font_info_cache: HashMap<usize, (FontId, IDWriteFontFace3)>,
    layout_line_scratch: Vec<u16>,
}

impl GPUState {
    fn new(directx_devices: &DirectXDevices) -> Result<Self> {
        let device = directx_devices.device.clone();
        let device_context = directx_devices.device_context.clone();

        let blend_state = {
            let mut blend_state = None;
            let desc = D3D11_BLEND_DESC {
                AlphaToCoverageEnable: false.into(),
                IndependentBlendEnable: false.into(),
                RenderTarget: [
                    D3D11_RENDER_TARGET_BLEND_DESC {
                        BlendEnable: true.into(),
                        SrcBlend: D3D11_BLEND_ONE,
                        DestBlend: D3D11_BLEND_INV_SRC_ALPHA,
                        BlendOp: D3D11_BLEND_OP_ADD,
                        SrcBlendAlpha: D3D11_BLEND_ONE,
                        DestBlendAlpha: D3D11_BLEND_INV_SRC_ALPHA,
                        BlendOpAlpha: D3D11_BLEND_OP_ADD,
                        RenderTargetWriteMask: D3D11_COLOR_WRITE_ENABLE_ALL.0 as u8,
                    },
                    Default::default(),
                    Default::default(),
                    Default::default(),
                    Default::default(),
                    Default::default(),
                    Default::default(),
                    Default::default(),
                ],
            };
            unsafe { device.CreateBlendState(&desc, Some(&mut blend_state)) }?;
            blend_state.unwrap()
        };

        let sampler = {
            let mut sampler = None;
            let desc = D3D11_SAMPLER_DESC {
                Filter: D3D11_FILTER_MIN_MAG_MIP_POINT,
                AddressU: D3D11_TEXTURE_ADDRESS_BORDER,
                AddressV: D3D11_TEXTURE_ADDRESS_BORDER,
                AddressW: D3D11_TEXTURE_ADDRESS_BORDER,
                MipLODBias: 0.0,
                MaxAnisotropy: 1,
                ComparisonFunc: D3D11_COMPARISON_ALWAYS,
                BorderColor: [0.0, 0.0, 0.0, 0.0],
                MinLOD: 0.0,
                MaxLOD: 0.0,
            };
            unsafe { device.CreateSamplerState(&desc, Some(&mut sampler)) }?;
            sampler
        };

        let vertex_shader = {
            let source = shader_resources::RawShaderBytes::new(
                shader_resources::ShaderModule::EmojiRasterization,
                shader_resources::ShaderTarget::Vertex,
            )?;
            let mut shader = None;
            unsafe { device.CreateVertexShader(source.as_bytes(), None, Some(&mut shader)) }?;
            shader.unwrap()
        };

        let pixel_shader = {
            let source = shader_resources::RawShaderBytes::new(
                shader_resources::ShaderModule::EmojiRasterization,
                shader_resources::ShaderTarget::Fragment,
            )?;
            let mut shader = None;
            unsafe { device.CreatePixelShader(source.as_bytes(), None, Some(&mut shader)) }?;
            shader.unwrap()
        };

        Ok(Self {
            device,
            device_context,
            sampler,
            blend_state,
            vertex_shader,
            pixel_shader,
        })
    }
}

impl DirectWriteTextSystem {
    /// Creates the text system, able to rasterize color glyphs once it has `directx_devices`.
    pub(crate) fn new(directx_devices: Option<&DirectXDevices>) -> Result<Self> {
        let factory: IDWriteFactory5 = unsafe { DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)? };
        // The `IDWriteInMemoryFontFileLoader` here is supported starting from
        // Windows 10 Creators Update, which consequently requires the entire
        // `DirectWriteTextSystem` to run on `win10 1703`+.
        let in_memory_loader = unsafe { factory.CreateInMemoryFontFileLoader()? };
        unsafe { factory.RegisterFontFileLoader(&in_memory_loader)? };
        let builder = unsafe { factory.CreateFontSetBuilder()? };
        let mut locale = [0u16; LOCALE_NAME_MAX_LENGTH as usize];
        unsafe { GetUserDefaultLocaleName(&mut locale) };
        let locale = HSTRING::from_wide(&locale);
        let text_renderer = TextRendererWrapper::new(locale.clone());

        let gpu_state = directx_devices.map(GPUState::new).transpose()?;

        let system_subpixel_rendering = get_system_subpixel_rendering();
        let system_ui_font_name = get_system_ui_font_name();
        let components = DirectWriteComponents {
            locale,
            factory,
            in_memory_loader,
            builder,
            text_renderer,
            system_ui_font_name,
            system_subpixel_rendering,
        };

        let system_font_collection = unsafe {
            let mut result = None;
            components
                .factory
                .GetSystemFontCollection(false, &mut result, true)?;
            result.context("Failed to get system font collection")?
        };
        let custom_font_set = unsafe { components.builder.CreateFontSet()? };
        let custom_font_collection = unsafe {
            components
                .factory
                .CreateFontCollectionFromFontSet(&custom_font_set)?
        };

        Ok(Self {
            components,
            state: RwLock::new(DirectWriteState {
                gpu_state,
                system_font_collection,
                custom_font_collection,
                fonts: Vec::new(),
                font_to_font_id: HashMap::default(),
                font_info_cache: HashMap::default(),
                layout_line_scratch: Vec::new(),
            }),
        })
    }

    /// Uses `directx_devices` to rasterize color glyphs, replacing any previous devices, for
    /// example after the device was lost.
    pub(crate) fn handle_gpu_lost(&self, directx_devices: &DirectXDevices) -> Result<()> {
        self.state.write().handle_gpu_lost(directx_devices)
    }

    /// Releases the GPU state, when the platform switches to headless mode.
    pub(crate) fn release_gpu(&self) {
        self.state.write().gpu_state = None;
    }
}

impl PlatformTextSystem for DirectWriteTextSystem {
    fn add_fonts(&self, fonts: Vec<Cow<'static, [u8]>>) -> Result<()> {
        self.state.write().add_fonts(&self.components, fonts)
    }

    fn all_font_names(&self) -> Vec<String> {
        self.state.read().all_font_names(&self.components)
    }

    fn font_id(&self, font: &Font) -> Result<FontId> {
        let lock = self.state.upgradable_read();
        if let Some(font_id) = lock.font_to_font_id.get(font) {
            Ok(*font_id)
        } else {
            RwLockUpgradableReadGuard::upgrade(lock)
                .select_and_cache_font(&self.components, font)
                .with_context(|| format!("Failed to select font: {:?}", font))
        }
    }

    fn font_metrics(&self, font_id: FontId) -> FontMetrics {
        self.state.read().font_metrics(font_id)
    }

    fn typographic_bounds(&self, font_id: FontId, glyph_id: GlyphId) -> Result<Bounds<f32>> {
        self.state.read().get_typographic_bounds(font_id, glyph_id)
    }

    fn advance(&self, font_id: FontId, glyph_id: GlyphId) -> anyhow::Result<Size<f32>> {
        self.state.read().get_advance(font_id, glyph_id)
    }

    fn glyph_for_char(&self, font_id: FontId, ch: char) -> Option<GlyphId> {
        self.state.read().glyph_for_char(font_id, ch)
    }

    fn glyph_raster_bounds(
        &self,
        params: &RenderGlyphParams,
    ) -> anyhow::Result<Bounds<DevicePixels>> {
        self.state.read().raster_bounds(&self.components, params)
    }

    fn rasterize_glyph(
        &self,
        params: &RenderGlyphParams,
        raster_bounds: Bounds<DevicePixels>,
    ) -> anyhow::Result<(Size<DevicePixels>, Vec<u8>)> {
        self.state
            .read()
            .rasterize_glyph(&self.components, params, raster_bounds)
    }

    fn pixel_exact_glyphs(&self, font_id: FontId) -> bool {
        self.state
            .read()
            .fonts
            .get(font_id.0)
            .is_some_and(|font| font.pixel_exact)
    }

    fn layout_line(&self, text: &str, font_size: Pixels, runs: &[FontRun]) -> LineLayout {
        self.state
            .write()
            .layout_line(&self.components, text, font_size, runs)
            .log_err()
            .unwrap_or(LineLayout {
                font_size,
                ..Default::default()
            })
    }

    fn layout_line_into(
        &self,
        text: &str,
        font_size: Pixels,
        runs: &[FontRun],
        index_base: usize,
        out: &mut Vec<ShapedRun>,
    ) -> (Pixels, Pixels, Pixels) {
        let first = out.len();
        let shaped = self
            .state
            .write()
            .layout_line_into(
                &self.components,
                text,
                font_size,
                runs,
                index_base,
                out,
                false,
            )
            .log_err();
        shaped.unwrap_or_else(|| {
            out.truncate(first);
            (px(0.), px(0.), px(0.))
        })
    }

    /// KaminIDE patch: a run joins the shaping range of the run before it
    /// exactly when `layout_line_into` folds it (same size, collection,
    /// physical face and features); every other boundary starts a new
    /// DirectWrite format range, and DirectWrite shapes ranges apart.
    fn shapes_apart(&self, a: (FontId, Pixels), b: (FontId, Pixels)) -> bool {
        let state = self.state.read();
        let (Some(x), Some(y)) = (state.fonts.get(a.0.0), state.fonts.get(b.0.0)) else {
            return false;
        };
        a.1 != b.1
            || x.font_collection != y.font_collection
            || x.face_key != y.face_key
            || x.features_key != y.features_key
    }

    fn recommended_rendering_mode(
        &self,
        font_id: FontId,
        _font_size: Pixels,
    ) -> TextRenderingMode {
        // KaminIDE patch: Ahem (`pixel_exact`) растеризуется только точно и
        // только в оттенках серого — ClearType ему не предлагается.
        if self.pixel_exact_glyphs(font_id) {
            return TextRenderingMode::Grayscale;
        }
        if self.components.system_subpixel_rendering {
            TextRenderingMode::Subpixel
        } else {
            TextRenderingMode::Grayscale
        }
    }
}

impl DirectWriteState {
    fn select_and_cache_font(
        &mut self,
        components: &DirectWriteComponents,
        font: &Font,
    ) -> Option<FontId> {
        let select_font = |this: &mut DirectWriteState, font: &Font| -> Option<FontId> {
            let info = [&this.custom_font_collection, &this.system_font_collection]
                .into_iter()
                .find_map(|font_collection| unsafe {
                    DirectWriteState::make_font_from_font_collection(
                        font,
                        font_collection,
                        components,
                        &[&this.custom_font_collection, &this.system_font_collection],
                    )
                })?;

            let font_id = FontId(this.fonts.len());
            let font_face = info.font_face.clone();
            let font_face_key = font_face.cast::<IUnknown>().unwrap().as_raw().addr();
            this.fonts.push(info);
            this.font_info_cache.insert(font_face_key, (font_id, font_face));
            Some(font_id)
        };

        let mut font_id = select_font(self, font);
        if font_id.is_none() {
            // try updating system fonts and reselect
            let mut collection = None;
            let font_collection_updated = unsafe {
                components
                    .factory
                    .GetSystemFontCollection(false, &mut collection, true)
            }
            .log_err()
            .is_some();
            if font_collection_updated && let Some(collection) = collection {
                self.system_font_collection = collection;
            }
            font_id = select_font(self, font);
        };
        // KaminIDE patch: недостающее семейство заменяется системным шрифтом
        // интерфейса С ТЕМИ ЖЕ весом/начертанием/шириной/возможностями, а не
        // общим запасным стеком `TextSystem` (тот теряет вес и курсив). Прежде
        // проверка в тестовой сборке обрывала ПРОЦЕСС, стоило странице
        // попросить шрифт, которого на машине нет, — а страницы мы рисуем
        // чужие.
        if font_id.is_none() && font.family != components.system_ui_font_name {
            log::error!(
                "{} not found, use {} instead.",
                font.family,
                components.system_ui_font_name
            );
            let substitute = Font {
                family: components.system_ui_font_name.clone(),
                ..font.clone()
            };
            font_id = select_font(self, &substitute);
        }
        // KaminIDE patch: пустое/битое имя семейства роняло рендер целиком
        // (`font: 0 x` в WPT); первый зарегистрированный шрифт всегда
        // существует.
        if font_id.is_none() && !self.fonts.is_empty() {
            font_id = Some(FontId(0));
        }
        let font_id = font_id?;
        self.font_to_font_id.insert(font.clone(), font_id);
        Some(font_id)
    }

    fn add_fonts(
        &mut self,
        components: &DirectWriteComponents,
        fonts: Vec<Cow<'static, [u8]>>,
    ) -> Result<()> {
        for font_data in fonts {
            // KaminIDE patch: `CreateInMemoryFontFileReference` с
            // `ownerObject: None` НЕ копирует данные — память обязана жить,
            // пока жива фабрика. Владеющий буфер здесь дропался в конце
            // итерации, DirectWrite оставался с висячим указателем, и
            // добавленный шрифт молча выпадал из коллекции (страничные
            // `@font-face` не работали вовсе). Шрифты добавляются считанные
            // разы за процесс — утечка осознанная.
            let data: &'static [u8] = match font_data {
                Cow::Borrowed(data) => data,
                Cow::Owned(data) => Box::leak(data.into_boxed_slice()),
            };
            unsafe {
                let font_file = components
                    .in_memory_loader
                    .CreateInMemoryFontFileReference(
                        &components.factory,
                        data.as_ptr().cast(),
                        data.len() as _,
                        None,
                    )?;
                components.builder.AddFontFile(&font_file)?;
            }
        }
        let set = unsafe { components.builder.CreateFontSet()? };
        let collection = unsafe { components.factory.CreateFontCollectionFromFontSet(&set)? };
        self.custom_font_collection = collection;

        Ok(())
    }

    unsafe fn generate_font_features(
        factory: &IDWriteFactory5,
        font_features: &FontFeatures,
    ) -> Result<IDWriteTypography> {
        let direct_write_features = unsafe { factory.CreateTypography()? };
        apply_font_features(&direct_write_features, font_features)?;
        Ok(direct_write_features)
    }

    unsafe fn make_font_from_font_collection(
        &Font {
            ref family,
            ref features,
            fallbacks: ref font_fallbacks,
            weight,
            style,
            // KaminIDE patch: ширина начертания (`font-stretch`). Узкое или
            // широкое начертание — это ОТДЕЛЬНЫЙ шрифт семейства, поэтому
            // выбирается здесь, при подборе, а не включается возможностью.
            stretch,
            variations: ref axes,
        }: &Font,
        collection: &IDWriteFontCollection1,
        components: &DirectWriteComponents,
        fallback_collections: &[&IDWriteFontCollection1],
    ) -> Option<FontInfo> {
        const SYSTEM_UI_FONT_NAME: &str = ".SystemUIFont";
        let factory = &components.factory;
        let system_ui_font_name = &components.system_ui_font_name;
        let family = if family == SYSTEM_UI_FONT_NAME {
            system_ui_font_name
        } else {
            gpui::font_name_with_fallbacks_shared(family, system_ui_font_name)
        };
        let family_name = family.as_str();
        let fontset = unsafe { collection.GetFontSet().log_err()? };
        let font_family_h = HSTRING::from(family_name);
        let font = unsafe {
            fontset
                .GetMatchingFonts(
                    &font_family_h,
                    font_weight_to_dwrite(weight),
                    to_dwrite_stretch(stretch),
                    font_style_to_dwrite(style),
                )
                .log_err()?
        };
        // KaminIDE patch: запрет подмены начертания (`font-synthesis-weight`
        // и `-style`, css-fonts-4 §6.5) приходит своими тегами возможностей
        // `nsyw`/`nsys`: настоящих тегов OpenType для этого нет, а иного
        // канала к подбору грани у нас нет. Поддельная грань (у DirectWrite
        // это `DWRITE_FONT_SIMULATIONS_BOLD`/`_OBLIQUE`) при запрете
        // пропускается — берётся настоящая, пусть и обычного начертания.
        let no_synth = |tag: &str| {
            features
                .tag_value_list()
                .iter()
                .any(|(t, v)| t == tag && *v > 0)
        };
        let (no_bold, no_oblique) = (no_synth("nsyw"), no_synth("nsys"));
        // Если поддельны ВСЕ грани запроса (в семействе нет настоящего
        // жирного/курсивного), заново спрашиваем обычную грань: иначе подбор
        // возвращал пустоту и шрифт подменялся чужим целиком
        // (`font-face-local-not-family`, `italic-oblique-fallback`).
        let font = if no_bold || no_oblique {
            let plain = unsafe {
                fontset
                    .GetMatchingFonts(
                        &font_family_h,
                        font_weight_to_dwrite(if no_bold { FontWeight::NORMAL } else { weight }),
                        to_dwrite_stretch(stretch),
                        font_style_to_dwrite(if no_oblique { FontStyle::Normal } else { style }),
                    )
                    .log_err()
            };
            let all_simulated = {
                let count = unsafe { font.GetFontCount() };
                (0..count).all(|i| {
                    let sim = unsafe {
                        font.GetFontFaceReference(i)
                            .ok()
                            .and_then(|r| r.CreateFontFace().ok())
                            .map(|f| f.GetSimulations())
                    };
                    sim.is_none_or(|s| {
                        (no_bold && s.0 & DWRITE_FONT_SIMULATIONS_BOLD.0 != 0)
                            || (no_oblique && s.0 & DWRITE_FONT_SIMULATIONS_OBLIQUE.0 != 0)
                    })
                })
            };
            match plain {
                Some(p) if all_simulated => p,
                _ => font,
            }
        } else {
            font
        };
        let total_number = unsafe { font.GetFontCount() };
        // KaminIDE patch: документ просит подбор веса по CSS (тег `cssw`, см.
        // `css_weight`) — выбранная грань идёт первой, с подделкой жирного,
        // если её требует правило; остальные — прежним порядком DirectWrite.
        let css_pick = if no_synth("cssw") {
            css_weight::css_weight_pick(
                factory,
                collection,
                &font_family_h,
                &font,
                weight.0,
                !no_bold,
            )
        } else {
            None
        };
        // Порядок попыток: выбранная по CSS грань (если есть), затем набор
        // DirectWrite (`None` — индекс в нём).
        let order = css_pick
            .iter()
            .map(|_| None)
            .chain((0..total_number).map(Some));
        for slot in order {
            let res = maybe!({
                let font_face_ref = match (slot, css_pick.as_ref()) {
                    (Some(index), _) => unsafe { font.GetFontFaceReference(index).log_err()? },
                    (None, Some(pick)) => pick.face.clone(),
                    (None, None) => return None,
                };
                let font_face = match (slot, css_pick.as_ref()) {
                    (None, Some(pick)) => unsafe {
                        font_face_ref
                            .CreateFontFaceWithSimulations(pick.simulations)
                            .log_err()?
                    },
                    _ => unsafe { font_face_ref.CreateFontFace().log_err()? },
                };
                // KaminIDE patch: the instance of a variable face (`variations`).
                let instance = variations::instance(factory, &font_face, &font_family_h, axes);
                let font_face = instance.as_ref().map_or(font_face, |i| i.face.clone());
                let sims = unsafe { font_face.GetSimulations() };
                if (no_bold && sims.0 & DWRITE_FONT_SIMULATIONS_BOLD.0 != 0)
                    || (no_oblique && sims.0 & DWRITE_FONT_SIMULATIONS_OBLIQUE.0 != 0)
                {
                    return None;
                }
                // KaminIDE patch: PostScript-имя — ключ физической грани для
                // шейпинга через границу коробок и признак Ahem.
                let postscript_name =
                    get_postscript_name(&font_face, &components.locale).log_err()?;
                let direct_write_features =
                    unsafe { Self::generate_font_features(factory, features).log_err()? };
                let fallbacks = font_fallbacks.as_ref().and_then(|fallbacks| {
                    Self::generate_font_fallbacks(fallbacks, None, factory, fallback_collections)
                        .log_err()
                        .flatten()
                });
                // KaminIDE patch: те же подстановки, но только для своего
                // семейства — для строк из нескольких семейств (`layout_fallbacks`).
                let scoped_fallbacks = font_fallbacks.as_ref().and_then(|fallbacks| {
                    Self::generate_font_fallbacks(
                        fallbacks,
                        Some(family_name),
                        factory,
                        fallback_collections,
                    )
                    .log_err()
                    .flatten()
                });
                let font_info = FontInfo {
                    font_family_h: font_family_h.clone(),
                    font_face,
                    features: direct_write_features,
                    fallbacks,
                    scoped_fallbacks,
                    fallback_key: font_fallbacks.clone(),
                    vert_advance: features
                        .tag_value_list()
                        .iter()
                        .any(|(tag, value)| tag == "vert" && *value > 0),
                    features_key: format!("{:?}", features.tag_value_list()),
                    pixel_exact: family_name.eq_ignore_ascii_case("ahem")
                        || postscript_name.eq_ignore_ascii_case("ahem"),
                    face_key: match &instance {
                        Some(own) => postscript_name + &variations::key(&own.face),
                        None => postscript_name,
                    },
                    font_collection: match (&instance, slot, css_pick.as_ref()) {
                        (Some(own), ..) => own.collection.clone(),
                        (None, None, Some(pick)) => pick.collection.clone(),
                        _ => collection.clone(),
                    },
                    layout_weight: match (&instance, slot, css_pick.as_ref()) {
                        (Some(own), ..) => Some(own.weight),
                        (None, None, Some(pick)) => Some(pick.layout_weight),
                        _ => None,
                    },
                };
                Some(font_info)
            });
            if res.is_some() {
                return res;
            }
        }
        None
    }

    fn layout_line(
        &mut self,
        components: &DirectWriteComponents,
        text: &str,
        font_size: Pixels,
        font_runs: &[FontRun],
    ) -> Result<LineLayout> {
        if font_runs.is_empty() {
            return Ok(LineLayout {
                font_size,
                ..Default::default()
            });
        }
        // KaminIDE patch: the glyph run list is sized at its first run
        // (`RendererContext::reserve`): a line that draws no glyph run keeps
        // no list, as before.
        let mut runs = Vec::new();
        let (width, ascent, descent) =
            self.layout_line_into(components, text, font_size, font_runs, 0, &mut runs, true)?;
        Ok(LineLayout {
            font_size,
            width,
            ascent,
            descent,
            runs,
            len: text.len(),
        })
    }

    /// KaminIDE patch: the shaping ranges `layout_line_into` gives the
    /// non-empty runs of `font_runs` (a run joins the range before it when it
    /// is folded there: same size, collection, physical face and features).
    /// No more than the glyph runs DirectWrite draws for them.
    fn shaping_ranges(&self, font_runs: &[FontRun]) -> usize {
        let mut ranges = 0;
        let mut applied: Option<&FontRun> = None;
        // KaminIDE patch: blank runs draw no glyph run (`blank_runs`).
        for run in font_runs
            .iter()
            .filter(|r| r.len > 0 && !blank_runs::is_blank(r.font_size))
        {
            let joins = applied.is_some_and(|a| {
                let (x, y) = (&self.fonts[run.font_id.0], &self.fonts[a.font_id.0]);
                !run.break_ligatures
                    && run.font_size == a.font_size
                    && x.font_collection == y.font_collection
                    && x.face_key == y.face_key
                    && x.features_key == y.features_key
                    && x.fallback_key == y.fallback_key
            });
            if !joins {
                ranges += 1;
                applied = Some(run);
            }
        }
        ranges
    }

    /// KaminIDE patch: `layout_line` appending its glyph runs to `out`, glyph
    /// indices offset by `index_base`; returns width, ascent and descent.
    /// `own`: `out` holds only this line, so runs split back from folded
    /// ranges go into a list sized like the drawn one. Every run carries its
    /// own em size, so the line size is not consulted.
    #[allow(clippy::too_many_arguments)]
    fn layout_line_into(
        &mut self,
        components: &DirectWriteComponents,
        text: &str,
        _font_size: Pixels,
        font_runs: &[FontRun],
        index_base: usize,
        out: &mut Vec<ShapedRun>,
        own: bool,
    ) -> Result<(Pixels, Pixels, Pixels)> {
        // KaminIDE patch: a line of blank runs has no glyph, advance or
        // extent and is not shaped (`blank_runs`).
        if font_runs
            .iter()
            .all(|run| blank_runs::is_blank(run.font_size))
        {
            return Ok((px(0.), px(0.), px(0.)));
        }
        // KaminIDE patch: the em size each run is shaped at; `prev` is the
        // size of the run before it (`blank_runs::stand_in`).
        let shaping_size = |index: usize, prev: Option<f32>| {
            let size = font_runs[index].font_size;
            if blank_runs::is_blank(size) {
                let next = font_runs.get(index + 1).map(|run| run.font_size.as_f32());
                blank_runs::stand_in(prev, next)
            } else {
                size.as_f32()
            }
        };
        unsafe {
            self.layout_line_scratch.clear();
            self.layout_line_scratch.extend(text.encode_utf16());
            let text_wide = &*self.layout_line_scratch;

            // KaminIDE patch: участки, чьи прогоны просят `vert`, — их
            // продвижение возьмётся из вертикальных метрик в отрисовщике.
            let mut vert_ranges: Vec<(u32, u32)> = Vec::new();
            // KaminIDE patch: UTF-16 ranges of blank runs, dropped by the renderer.
            let mut blank_ranges: Vec<(u32, u32)> = Vec::new();
            // KaminIDE patch: runs whose fallback faces are normalized (`size_adjust`).
            let mut adjusted: Vec<size_adjust::AdjustedRun> = Vec::new();
            {
                let mut u8_at = 0usize;
                let mut u16_at = 0u32;
                for run in font_runs {
                    // KaminIDE patch: контракт «len на границе знака» ничем
                    // не гарантирован — кривой прогон не должен ронять кадр.
                    let len16 = text
                        .get(u8_at..(u8_at + run.len))
                        .unwrap_or("")
                        .encode_utf16()
                        .count() as u32;
                    if self.fonts[run.font_id.0].vert_advance {
                        vert_ranges.push((u16_at, len16));
                    }
                    if blank_runs::is_blank(run.font_size) && len16 > 0 {
                        blank_ranges.push((u16_at, len16));
                    }                    if len16 > 0
                        && !blank_runs::is_blank(run.font_size)
                        && self.fonts[run.font_id.0]
                            .fallback_key
                            .as_ref()
                            .and_then(FontFallbacks::size_adjustment)
                            .is_some()
                    {
                        adjusted.push(size_adjust::AdjustedRun {
                            start: u16_at,
                            len: len16,
                            font: run.font_id,
                            size: run.font_size.as_f32(),
                        });
                    }
                    u8_at += run.len;
                    u16_at += len16;
                }
            }

            let mut utf8_offset = 0usize;
            let mut utf16_offset = 0u32;
            let text_layout = {
                let first_run = &font_runs[0];
                let font_info = &self.fonts[first_run.font_id.0];
                let collection = &font_info.font_collection;
                let format: IDWriteTextFormat1 = components
                    .factory
                    .CreateTextFormat(
                        &font_info.font_family_h,
                        collection,
                        font_info
                            .layout_weight
                            .unwrap_or_else(|| font_info.font_face.GetWeight()),
                        font_info.font_face.GetStyle(),
                        // KaminIDE patch: ширина уже учтена при подборе начертания.
                        font_info.font_face.GetStretch(),
                        // KaminIDE patch: кегль ПЕРВОГО прогона, а не блока —
                        // у прогонов он теперь свой.
                        shaping_size(0, None),
                        &components.locale,
                    )?
                    .cast()?;
                let fallbacks = self.layout_fallbacks(components, font_runs)?;

                if let Some(fallbacks) = fallbacks {
                    format.SetFontFallback(&fallbacks)?;
                }

                let layout = components.factory.CreateTextLayout(
                    text_wide,
                    &format,
                    f32::INFINITY,
                    f32::INFINITY,
                )?;
                let current_text = text
                    .get(utf8_offset..(utf8_offset + first_run.len))
                    .unwrap_or("");
                utf8_offset += first_run.len;
                let current_text_utf16_length = current_text.encode_utf16().count() as u32;
                let text_range = DWRITE_TEXT_RANGE {
                    startPosition: utf16_offset,
                    length: current_text_utf16_length,
                };
                layout.SetTypography(&font_info.features, text_range)?;
                utf16_offset += current_text_utf16_length;

                layout
            };

            // KaminIDE patch: стоячее вертикальное письмо. Возможность `vert`
            // через SetTypography DirectWrite в горизонтальной строке НЕ
            // применяет (вертикальными формами он управляет сам, по
            // направлению чтения) — поэтому строка со стоячими глифами
            // раскладывается вертикальным направлением: подстановка `vert` и
            // вертикальные продвижения (vmtx) приходят от самого DirectWrite.
            // Включается только когда стоячие глифы просят ВСЕ прогоны —
            // куски смешанной ориентации остаются горизонтальными.
            if !vert_ranges.is_empty() && vert_ranges.len() == font_runs.len() {
                text_layout.SetReadingDirection(DWRITE_READING_DIRECTION_TOP_TO_BOTTOM)?;
                text_layout.SetFlowDirection(DWRITE_FLOW_DIRECTION_RIGHT_TO_LEFT)?;
            }

            // KaminIDE patch: шейпинг через границу коробок (css-text-3 §7.4
            // «boundary shaping»). DirectWrite рвёт шейпинг на границе диапазона
            // формата, и `ع<b>ع</b>ع` набирался изолированными формами
            // (Blink шейпит с контекстом соседей). Прогон той же ФИЗИЧЕСКОЙ
            // грани — отличие лишь синтетическим bold/oblique, ID глифов
            // совпадают — диапазона не получает: он набирается гранью
            // действующего формата, а после раскладки его глифы переводятся
            // на свой `font_id` (растеризация — уже с симуляцией).
            // Настоящая другая грань (свой файл) рвёт шейпинг, как и прежде.
            let mut folded: Vec<(usize, usize, FontId)> = Vec::new();
            let mut applied = font_runs[0].font_id;
            let mut applied_size = shaping_size(0, None);
            let mut prev_size = applied_size;
            for (run_index, run) in font_runs.iter().enumerate().skip(1) {
                let font_info = &self.fonts[run.font_id.0];
                let current_text = text
                    .get(utf8_offset..(utf8_offset + run.len))
                    .unwrap_or("");
                let run_utf8_start = utf8_offset;
                utf8_offset += run.len;
                let current_text_utf16_length = current_text.encode_utf16().count() as u32;
                let base = &self.fonts[applied.0];
                let run_size = shaping_size(run_index, Some(prev_size));
                prev_size = run_size;
                if !run.break_ligatures
                    && run_size == applied_size
                    && font_info.font_collection == base.font_collection
                    && font_info.face_key == base.face_key
                    && font_info.features_key == base.features_key
                    && font_info.fallback_key == base.fallback_key
                {
                    if run.font_id != applied {
                        folded.push((run_utf8_start, run.len, run.font_id));
                    }
                    utf16_offset += current_text_utf16_length;
                    continue;
                }
                applied = run.font_id;
                applied_size = run_size;

                let collection = &font_info.font_collection;
                let text_range = DWRITE_TEXT_RANGE {
                    startPosition: utf16_offset,
                    length: current_text_utf16_length,
                };
                utf16_offset += current_text_utf16_length;
                text_layout.SetFontCollection(collection, text_range)?;
                text_layout.SetFontFamilyName(&font_info.font_family_h, text_range)?;
                // Upstream's alternating nudge prevents ligatures spanning style runs.
                // Browser callers opt out to retain CSS boundary shaping (§7.4).
                let size = if run.break_ligatures && run_index % 2 == 1 {
                    run_size.next_up()
                } else {
                    run_size
                };
                text_layout.SetFontSize(size, text_range)?;
                text_layout.SetFontStyle(font_info.font_face.GetStyle(), text_range)?;
                text_layout.SetFontWeight(
                    font_info
                        .layout_weight
                        .unwrap_or_else(|| font_info.font_face.GetWeight()),
                    text_range,
                )?;
                text_layout.SetTypography(&font_info.features, text_range)?;
            }
            if !adjusted.is_empty() {
                self.pin_adjusted_faces(components, &text_layout, text_wide, &adjusted)?;
            }

            // KaminIDE patch: подъём и спуск строки — от ПЕРВОГО ДОСТУПНОГО
            // шрифта каждого прогона (`FontRun.font_id` кладёт туда
            // `resolve_font`), а НЕ от набранной строки. Максимум по прогонам
            // сохраняет прежнее свойство: кусок крупнее поднимает всю строку,
            // как и в браузере.
            //
            // `DWRITE_LINE_METRICS` описывает строку ПОСЛЕ подстановки: в неё
            // входят метрики запасного шрифта, взятого DirectWrite под знак,
            // которого в основном шрифте нет. css-inline-3 §3 дословно: «When
            // its computed 'line-height' is not ''normal'', its layout bounds
            // are derived solely from metrics of its first available font
            // (ignoring glyphs from other fonts)»; заметка там же — «Metrics
            // from fonts other than the first available font only impact the
            // layout bounds of an inline box with ''line-height: normal''».
            // Blink так и делает: `ComputeTextMetrics` всегда читает
            // `PrimaryFont()->GetFontMetrics()` (`inline_box_state.cc:121-131`),
            // а объединение использованных шрифтов (`AccumulateUsedFonts`
            // :250-266) стоит под гейтом `include_used_fonts =
            // styleref.LineHeight().IsAuto()` (:164).
            //
            // Замер листа текста (`elements/text.rs:495-499`) уже считает
            // базовую линию по этому же шрифту, а отрисовка
            // (`text_system/line.rs:274`) — по `layout.ascent/descent`:
            // `A&#x2007;<span>B</span>` при `font: 100px/1 Ahem` рисовало
            // зелёный квадрат на 11.4 точки ниже короба, и сверху оставалась
            // красная полоса (`line-breaking-atomic-003/014/018`, снимки
            // `target/wpt-shots/q4,q5,q6,p5.png`).
            //
            // Зазор строк (`line_gap`) сюда не входит: css-inline-3 разрешает
            // подмешивать его в A и D только при `line-height: normal`, а сам
            // `normal` наш движок и так считает как A+D первого доступного
            // шрифта (`crates/html/src/metrics.rs:261`).
            //
            // `FontMetrics::descent` знаковый (DirectWrite отдаёт со знаком
            // минус, `direct_write.rs:897`) — берём модуль.
            let (mut ascent, mut descent) = (px(0.), px(0.));
            // KaminIDE patch: a blank run's metrics are scaled to zero.
            for run in font_runs
                .iter()
                .filter(|run| !blank_runs::is_blank(run.font_size))
            {
                let m = self.font_metrics(run.font_id);
                ascent = ascent.max(m.ascent(run.font_size));
                descent = descent.max(m.descent(run.font_size).abs());
            }

            let first = out.len();
            let reserve = if own {
                self.shaping_ranges(font_runs)
            } else {
                0
            };
            // KaminIDE patch: контекст ОБЯЗАН быть &mut с рождения — колбэк
            // отрисовщика мутирует его через указатель, а указатель,
            // производный от &T, мутировать нельзя (UB по правилам
            // алиасинга: оптимизатор вправе счесть width нулём).
            let mut renderer_context = RendererContext {
                text_system: self,
                font_runs,
                components,
                index_converter: StringIndexConverter::new(text),
                runs: &mut *out,
                reserve,
                index_base,
                width: 0.0,
                vert_ranges,
                blank_ranges,
            };
            let drawn = text_layout.Draw(
                Some((&raw mut renderer_context).cast::<c_void>().cast_const()),
                &components.text_renderer.0,
                0.0,
                0.0,
            );
            drawn?;
            let width = px(renderer_context.width);
            if !folded.is_empty() {
                let runs: Vec<ShapedRun> = if own {
                    let drawn = std::mem::take(out);
                    *out = Vec::with_capacity(drawn.len());
                    drawn
                } else {
                    out.drain(first..).collect()
                };
                for run in runs {
                    let (base_id, size) = (run.font_id, run.font_size);
                    let base_key = &self.fonts[base_id.0].face_key;
                    let mut cur: Option<ShapedRun> = None;
                    for g in run.glyphs {
                        // Только глифы ТОЙ ЖЕ грани: запасной шрифт DirectWrite
                        // для недостающих знаков остаётся при своём.
                        let id = folded
                            .iter()
                            .find(|&&(s, l, fid)| {
                                g.index - index_base >= s
                                    && g.index - index_base < s + l
                                    && self.fonts[fid.0].face_key == *base_key
                            })
                            .map_or(base_id, |&(_, _, fid)| fid);
                        match cur.as_mut() {
                            Some(c) if c.font_id == id => c.glyphs.push(g),
                            _ => {
                                if let Some(c) = cur.take() {
                                    out.push(c);
                                }
                                cur = Some(ShapedRun {
                                    font_id: id,
                                    glyphs: vec![g],
                                    font_size: size,
                                });
                            }
                        }
                    }
                    if let Some(c) = cur {
                        out.push(c);
                    }
                }
            }

            Ok((width, ascent, descent))
        }
    }

    fn font_metrics(&self, font_id: FontId) -> FontMetrics {
        unsafe {
            let font_info = &self.fonts[font_id.0];
            let mut metrics = std::mem::zeroed();
            font_info.font_face.GetMetrics(&mut metrics);

            FontMetrics {
                units_per_em: metrics.Base.designUnitsPerEm as _,
                ascent: metrics.Base.ascent as _,
                descent: -(metrics.Base.descent as f32),
                line_gap: metrics.Base.lineGap as _,
                underline_position: metrics.Base.underlinePosition as _,
                underline_thickness: metrics.Base.underlineThickness as _,
                cap_height: metrics.Base.capHeight as _,
                x_height: metrics.Base.xHeight as _,
                bounding_box: Bounds {
                    origin: Point {
                        x: metrics.glyphBoxLeft as _,
                        y: metrics.glyphBoxBottom as _,
                    },
                    size: Size {
                        width: (metrics.glyphBoxRight - metrics.glyphBoxLeft) as _,
                        height: (metrics.glyphBoxTop - metrics.glyphBoxBottom) as _,
                    },
                },
            }
        }
    }

    fn create_glyph_run_analysis(
        &self,
        components: &DirectWriteComponents,
        params: &RenderGlyphParams,
    ) -> Result<IDWriteGlyphRunAnalysis> {
        let font = &self.fonts[params.font_id.0];
        let glyph_id = [params.glyph_id.0 as u16];
        let advance = [0.0];
        let offset = [DWRITE_GLYPH_OFFSET::default()];
        let glyph_run = DWRITE_GLYPH_RUN {
            fontFace: ManuallyDrop::new(Some(unsafe { std::ptr::read(&***font.font_face) })),
            fontEmSize: params.font_size.as_f32(),
            glyphCount: 1,
            glyphIndices: glyph_id.as_ptr(),
            glyphAdvances: advance.as_ptr(),
            glyphOffsets: offset.as_ptr(),
            isSideways: BOOL(0),
            bidiLevel: 0,
        };
        // KaminIDE patch: Ahem (`pixel_exact`) is placed at its full sub-pixel
        // position on both axes (`Window::paint_glyph` quantizes y on the x
        // grid for it) and rasterized bi-level by pixel-centre sampling: a
        // pixel is inked iff its centre lies inside the outline, which for the
        // font's em-grid rectangles is exactly the device-pixel snapping of a
        // box with the same edges (each edge rounded to the nearest pixel
        // line). Antialiasing instead left a partially inked row/column on
        // every fractional edge (1.25 scale: 15px Ahem = 18.75 device px), so
        // the glyph never equalled the box drawn by the reference.
        // DirectWrite's ALIASED mode snaps the glyph origin to whole pixels
        // and its antialiased coverage is filtered (thresholding it inks an
        // extra pixel), so the glyph is rendered ALIASED and unhinted at
        // `EXACT_SUPERSAMPLE`× resolution, where the quarter-pixel origin is a
        // whole pixel, and sampled per device pixel (`rasterize_monochrome`).
        // Every other font is unaffected.
        // KaminIDE patch: ClearType (upstream `subpixel_rendering`) у Ahem не
        // применяется — точная растеризация только в оттенках серого.
        let exact = font.pixel_exact && !params.subpixel_rendering;
        let k = if exact { EXACT_SUPERSAMPLE as f32 } else { 1.0 };
        let transform = DWRITE_MATRIX {
            m11: params.scale_factor * k,
            m12: 0.0,
            m21: 0.0,
            m22: params.scale_factor * k,
            dx: 0.0,
            dy: 0.0,
        };
        let variants_y = if exact {
            SUBPIXEL_VARIANTS_X
        } else {
            SUBPIXEL_VARIANTS_Y
        };
        let baseline_origin_x =
            params.subpixel_variant.x as f32 / SUBPIXEL_VARIANTS_X as f32 / params.scale_factor;
        let baseline_origin_y =
            params.subpixel_variant.y as f32 / variants_y as f32 / params.scale_factor;

        let mut rendering_mode = DWRITE_RENDERING_MODE1::default();
        let mut grid_fit_mode = DWRITE_GRID_FIT_MODE::default();
        unsafe {
            font.font_face.GetRecommendedRenderingMode(
                params.font_size.as_f32(),
                // Using 96 as scale is applied by the transform
                96.0,
                96.0,
                Some(&transform),
                false,
                DWRITE_OUTLINE_THRESHOLD_ANTIALIASED,
                DWRITE_MEASURING_MODE_NATURAL,
                None,
                &mut rendering_mode,
                &mut grid_fit_mode,
            )?;
        }
        let rendering_mode = match rendering_mode {
            _ if exact => DWRITE_RENDERING_MODE1_ALIASED,
            DWRITE_RENDERING_MODE1_OUTLINE => DWRITE_RENDERING_MODE1_NATURAL_SYMMETRIC,
            m => m,
        };
        if exact {
            grid_fit_mode = DWRITE_GRID_FIT_MODE_DISABLED;
        }

        let antialias_mode = if params.subpixel_rendering {
            DWRITE_TEXT_ANTIALIAS_MODE_CLEARTYPE
        } else {
            DWRITE_TEXT_ANTIALIAS_MODE_GRAYSCALE
        };

        let glyph_analysis = unsafe {
            components.factory.CreateGlyphRunAnalysis(
                &glyph_run,
                Some(&transform),
                rendering_mode,
                DWRITE_MEASURING_MODE_NATURAL,
                grid_fit_mode,
                antialias_mode,
                baseline_origin_x,
                baseline_origin_y,
            )
        }?;
        Ok(glyph_analysis)
    }

    fn raster_bounds(
        &self,
        components: &DirectWriteComponents,
        params: &RenderGlyphParams,
    ) -> Result<Bounds<DevicePixels>> {
        let glyph_analysis = self.create_glyph_run_analysis(components, params)?;

        let texture_type = if params.subpixel_rendering {
            DWRITE_TEXTURE_CLEARTYPE_3x1
        } else {
            DWRITE_TEXTURE_ALIASED_1x1
        };

        let mut bounds = unsafe { glyph_analysis.GetAlphaTextureBounds(texture_type)? };
        // KaminIDE patch: supersampled `pixel_exact` raster -> device pixels
        // (a superset; columns without a sampled centre stay empty).
        if self.fonts[params.font_id.0].pixel_exact
            && !params.subpixel_rendering
            && bounds.right > bounds.left
        {
            let k = EXACT_SUPERSAMPLE;
            bounds = RECT {
                left: bounds.left.div_euclid(k),
                top: bounds.top.div_euclid(k),
                right: (bounds.right + k - 1).div_euclid(k),
                bottom: (bounds.bottom + k - 1).div_euclid(k),
            };
        }

        if bounds.right < bounds.left {
            Ok(Bounds {
                origin: point(0.into(), 0.into()),
                size: size(0.into(), 0.into()),
            })
        } else {
            Ok(Bounds {
                origin: point(bounds.left.into(), bounds.top.into()),
                size: size(
                    (bounds.right - bounds.left).into(),
                    (bounds.bottom - bounds.top).into(),
                ),
            })
        }
    }

    fn glyph_for_char(&self, font_id: FontId, ch: char) -> Option<GlyphId> {
        let font_info = &self.fonts[font_id.0];
        let codepoints = ch as u32;
        let mut glyph_indices = 0u16;
        unsafe {
            font_info
                .font_face
                .GetGlyphIndices(&raw const codepoints, 1, &raw mut glyph_indices)
                .log_err()
        }
        .map(|_| GlyphId(glyph_indices as u32))
    }

    fn rasterize_glyph(
        &self,
        components: &DirectWriteComponents,
        params: &RenderGlyphParams,
        glyph_bounds: Bounds<DevicePixels>,
    ) -> Result<(Size<DevicePixels>, Vec<u8>)> {
        if glyph_bounds.size.width.0 == 0 || glyph_bounds.size.height.0 == 0 {
            anyhow::bail!("glyph bounds are empty");
        }

        let bitmap_data = if params.is_emoji {
            if let Ok(color) = self.rasterize_color(components, params, glyph_bounds) {
                color
            } else {
                let monochrome = self.rasterize_monochrome(components, params, glyph_bounds)?;
                monochrome
                    .into_iter()
                    .flat_map(|pixel| [0, 0, 0, pixel])
                    .collect::<Vec<_>>()
            }
        } else {
            self.rasterize_monochrome(components, params, glyph_bounds)?
        };

        Ok((glyph_bounds.size, bitmap_data))
    }

    fn rasterize_monochrome(
        &self,
        components: &DirectWriteComponents,
        params: &RenderGlyphParams,
        glyph_bounds: Bounds<DevicePixels>,
    ) -> Result<Vec<u8>> {
        let glyph_analysis = self.create_glyph_run_analysis(components, params)?;
        if !params.subpixel_rendering {
            let mut bitmap_data =
                vec![0u8; glyph_bounds.size.width.0 as usize * glyph_bounds.size.height.0 as usize];
            if self.fonts[params.font_id.0].pixel_exact {
                // KaminIDE patch: sample the supersampled bi-level raster at each
                // device pixel's centre, taken just above/left of it (k/2 - 1):
                // an edge exactly on the centre then counts like box edge
                // rounding does (x.5 rounds up: excluded at the top/left,
                // included at the bottom/right).
                let k = EXACT_SUPERSAMPLE;
                let (w, h) = (glyph_bounds.size.width.0, glyph_bounds.size.height.0);
                let mut hi = vec![0u8; (w * k) as usize * (h * k) as usize];
                unsafe {
                    glyph_analysis.CreateAlphaTexture(
                        DWRITE_TEXTURE_ALIASED_1x1,
                        &RECT {
                            left: glyph_bounds.origin.x.0 * k,
                            top: glyph_bounds.origin.y.0 * k,
                            right: (glyph_bounds.origin.x.0 + w) * k,
                            bottom: (glyph_bounds.origin.y.0 + h) * k,
                        },
                        &mut hi,
                    )?;
                }
                let c = k / 2 - 1;
                for y in 0..h {
                    for x in 0..w {
                        let sample = hi[((y * k + c) * w * k + x * k + c) as usize];
                        bitmap_data[(y * w + x) as usize] = if sample >= 128 { 255 } else { 0 };
                    }
                }
                return Ok(bitmap_data);
            }
            unsafe {
                glyph_analysis.CreateAlphaTexture(
                    DWRITE_TEXTURE_ALIASED_1x1,
                    &RECT {
                        left: glyph_bounds.origin.x.0,
                        top: glyph_bounds.origin.y.0,
                        right: glyph_bounds.size.width.0 + glyph_bounds.origin.x.0,
                        bottom: glyph_bounds.size.height.0 + glyph_bounds.origin.y.0,
                    },
                    &mut bitmap_data,
                )?;
            }

            return Ok(bitmap_data);
        }

        let width = glyph_bounds.size.width.0 as usize;
        let height = glyph_bounds.size.height.0 as usize;
        let pixel_count = width * height;

        let mut bitmap_data = vec![0u8; pixel_count * 4];

        unsafe {
            glyph_analysis.CreateAlphaTexture(
                DWRITE_TEXTURE_CLEARTYPE_3x1,
                &RECT {
                    left: glyph_bounds.origin.x.0,
                    top: glyph_bounds.origin.y.0,
                    right: glyph_bounds.size.width.0 + glyph_bounds.origin.x.0,
                    bottom: glyph_bounds.size.height.0 + glyph_bounds.origin.y.0,
                },
                &mut bitmap_data[..pixel_count * 3],
            )?;
        }

        // The output buffer expects RGBA data, so pad the alpha channel with zeros.
        for pixel_ix in (0..pixel_count).rev() {
            let src = pixel_ix * 3;
            let dst = pixel_ix * 4;
            (
                bitmap_data[dst],
                bitmap_data[dst + 1],
                bitmap_data[dst + 2],
                bitmap_data[dst + 3],
            ) = (
                bitmap_data[src],
                bitmap_data[src + 1],
                bitmap_data[src + 2],
                0,
            );
        }

        Ok(bitmap_data)
    }

    fn rasterize_color(
        &self,
        components: &DirectWriteComponents,
        params: &RenderGlyphParams,
        glyph_bounds: Bounds<DevicePixels>,
    ) -> Result<Vec<u8>> {
        // INVARIANT: the code below drives the *shared* D3D11 immediate context
        // (`Map`/`Unmap`/`Draw`/`CopyResource`), which `DirectXRenderer` and `DirectXAtlas` also
        // touch. An immediate `ID3D11DeviceContext` is not thread-safe, so this must only run on
        // the main UI thread (which it always is; text rasterization never leaves that thread).
        let gpu_state = self
            .gpu_state
            .as_ref()
            .context("rasterizing color glyphs needs a GPU, which headless mode has none of")?;
        let bitmap_size = glyph_bounds.size;
        let subpixel_shift = params
            .subpixel_variant
            .map(|v| v as f32 / SUBPIXEL_VARIANTS_X as f32);
        let baseline_origin_x = subpixel_shift.x / params.scale_factor;
        let baseline_origin_y = subpixel_shift.y / params.scale_factor;

        let transform = DWRITE_MATRIX {
            m11: params.scale_factor,
            m12: 0.0,
            m21: 0.0,
            m22: params.scale_factor,
            dx: 0.0,
            dy: 0.0,
        };

        let font = &self.fonts[params.font_id.0];
        let glyph_id = [params.glyph_id.0 as u16];
        let advance = [glyph_bounds.size.width.0 as f32];
        let offset = [DWRITE_GLYPH_OFFSET {
            advanceOffset: -glyph_bounds.origin.x.0 as f32 / params.scale_factor,
            ascenderOffset: glyph_bounds.origin.y.0 as f32 / params.scale_factor,
        }];
        let glyph_run = DWRITE_GLYPH_RUN {
            fontFace: ManuallyDrop::new(Some(unsafe { std::ptr::read(&***font.font_face) })),
            fontEmSize: params.font_size.as_f32(),
            glyphCount: 1,
            glyphIndices: glyph_id.as_ptr(),
            glyphAdvances: advance.as_ptr(),
            glyphOffsets: offset.as_ptr(),
            isSideways: BOOL(0),
            bidiLevel: 0,
        };

        // todo: support formats other than COLR
        let color_enumerator = unsafe {
            components.factory.TranslateColorGlyphRun(
                Vector2::new(baseline_origin_x, baseline_origin_y),
                &glyph_run,
                None,
                DWRITE_GLYPH_IMAGE_FORMATS_COLR,
                DWRITE_MEASURING_MODE_NATURAL,
                Some(&transform),
                0,
            )
        }?;

        let mut glyph_layers = Vec::new();
        let mut alpha_data = Vec::new();
        loop {
            let color_run = unsafe { color_enumerator.GetCurrentRun() }?;
            let color_run = unsafe { &*color_run };
            let image_format = color_run.glyphImageFormat & !DWRITE_GLYPH_IMAGE_FORMATS_TRUETYPE;
            if image_format == DWRITE_GLYPH_IMAGE_FORMATS_COLR {
                let color_analysis = unsafe {
                    components.factory.CreateGlyphRunAnalysis(
                        &color_run.Base.glyphRun as *const _,
                        Some(&transform),
                        DWRITE_RENDERING_MODE1_NATURAL_SYMMETRIC,
                        DWRITE_MEASURING_MODE_NATURAL,
                        DWRITE_GRID_FIT_MODE_DEFAULT,
                        DWRITE_TEXT_ANTIALIAS_MODE_GRAYSCALE,
                        baseline_origin_x,
                        baseline_origin_y,
                    )
                }?;

                let color_bounds =
                    unsafe { color_analysis.GetAlphaTextureBounds(DWRITE_TEXTURE_ALIASED_1x1) }?;

                let color_size = size(
                    color_bounds.right - color_bounds.left,
                    color_bounds.bottom - color_bounds.top,
                );
                if color_size.width > 0 && color_size.height > 0 {
                    alpha_data.clear();
                    alpha_data.resize((color_size.width * color_size.height) as usize, 0);
                    unsafe {
                        color_analysis.CreateAlphaTexture(
                            DWRITE_TEXTURE_ALIASED_1x1,
                            &color_bounds,
                            &mut alpha_data,
                        )
                    }?;

                    let run_color = {
                        let run_color = color_run.Base.runColor;
                        Rgba {
                            r: run_color.r,
                            g: run_color.g,
                            b: run_color.b,
                            a: run_color.a,
                        }
                    };
                    let bounds = bounds(point(color_bounds.left, color_bounds.top), color_size);
                    glyph_layers.push(GlyphLayerTexture::new(
                        gpu_state,
                        run_color,
                        bounds,
                        &alpha_data,
                    )?);
                }
            }

            let has_next = unsafe { color_enumerator.MoveNext() }
                .map(|e| e.as_bool())
                .unwrap_or(false);
            if !has_next {
                break;
            }
        }

        let render_target_texture = {
            let mut texture = None;
            let desc = D3D11_TEXTURE2D_DESC {
                Width: bitmap_size.width.0 as u32,
                Height: bitmap_size.height.0 as u32,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
                CPUAccessFlags: 0,
                MiscFlags: 0,
            };
            unsafe {
                gpu_state
                    .device
                    .CreateTexture2D(&desc, None, Some(&mut texture))
            }?;
            texture.unwrap()
        };

        let render_target_view = {
            let desc = D3D11_RENDER_TARGET_VIEW_DESC {
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                ViewDimension: D3D11_RTV_DIMENSION_TEXTURE2D,
                Anonymous: D3D11_RENDER_TARGET_VIEW_DESC_0 {
                    Texture2D: D3D11_TEX2D_RTV { MipSlice: 0 },
                },
            };
            let mut rtv = None;
            unsafe {
                gpu_state.device.CreateRenderTargetView(
                    &render_target_texture,
                    Some(&desc),
                    Some(&mut rtv),
                )
            }?;
            rtv
        };

        Self::composite_color_layers(
            gpu_state,
            &glyph_layers,
            bitmap_size,
            &render_target_texture,
            &render_target_view,
        )
    }

    fn composite_color_layers(
        gpu_state: &GPUState,
        glyph_layers: &[GlyphLayerTexture],
        bitmap_size: Size<DevicePixels>,
        render_target_texture: &ID3D11Texture2D,
        render_target_view: &Option<ID3D11RenderTargetView>,
    ) -> Result<Vec<u8>> {
        let params_buffer = {
            let desc = D3D11_BUFFER_DESC {
                ByteWidth: std::mem::size_of::<GlyphLayerTextureParams>() as u32,
                Usage: D3D11_USAGE_DYNAMIC,
                BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                CPUAccessFlags: D3D11_CPU_ACCESS_WRITE.0 as u32,
                MiscFlags: 0,
                StructureByteStride: 0,
            };

            let mut buffer = None;
            unsafe {
                gpu_state
                    .device
                    .CreateBuffer(&desc, None, Some(&mut buffer))
            }?;
            buffer
        };

        let staging_texture = {
            let mut texture = None;
            let desc = D3D11_TEXTURE2D_DESC {
                Width: bitmap_size.width.0 as u32,
                Height: bitmap_size.height.0 as u32,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                Usage: D3D11_USAGE_STAGING,
                BindFlags: 0,
                CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                MiscFlags: 0,
            };
            unsafe {
                gpu_state
                    .device
                    .CreateTexture2D(&desc, None, Some(&mut texture))
            }?;
            texture.unwrap()
        };

        let device_context = &gpu_state.device_context;
        unsafe { device_context.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP) };
        unsafe { device_context.VSSetShader(&gpu_state.vertex_shader, None) };
        unsafe { device_context.PSSetShader(&gpu_state.pixel_shader, None) };
        unsafe {
            device_context.VSSetConstantBuffers(0, Some(std::slice::from_ref(&params_buffer)))
        };
        unsafe {
            device_context.PSSetConstantBuffers(0, Some(std::slice::from_ref(&params_buffer)))
        };
        unsafe {
            device_context.OMSetRenderTargets(Some(std::slice::from_ref(render_target_view)), None)
        };
        unsafe {
            if let Some(render_target_view) = render_target_view.as_ref() {
                device_context.ClearRenderTargetView(render_target_view, &[0.0, 0.0, 0.0, 0.0]);
            }
        }
        unsafe { device_context.PSSetSamplers(0, Some(std::slice::from_ref(&gpu_state.sampler))) };
        unsafe { device_context.OMSetBlendState(&gpu_state.blend_state, None, 0xffffffff) };

        let crate::FontInfo {
            gamma_ratios,
            grayscale_enhanced_contrast,
            ..
        } = DirectXRenderer::get_font_info();

        for layer in glyph_layers {
            let params = GlyphLayerTextureParams {
                run_color: layer.run_color,
                bounds: layer.bounds,
                gamma_ratios: *gamma_ratios,
                grayscale_enhanced_contrast: *grayscale_enhanced_contrast,
                _pad: [0f32; 3],
            };
            unsafe {
                let mut dest = std::mem::zeroed();
                gpu_state.device_context.Map(
                    params_buffer.as_ref().unwrap(),
                    0,
                    D3D11_MAP_WRITE_DISCARD,
                    0,
                    Some(&mut dest),
                )?;
                std::ptr::copy_nonoverlapping(&params as *const _, dest.pData as *mut _, 1);
                gpu_state
                    .device_context
                    .Unmap(params_buffer.as_ref().unwrap(), 0);
            };

            let texture = [Some(layer.texture_view.clone())];
            unsafe { device_context.PSSetShaderResources(0, Some(&texture)) };

            let viewport = [D3D11_VIEWPORT {
                TopLeftX: layer.bounds.origin.x as f32,
                TopLeftY: layer.bounds.origin.y as f32,
                Width: layer.bounds.size.width as f32,
                Height: layer.bounds.size.height as f32,
                MinDepth: 0.0,
                MaxDepth: 1.0,
            }];
            unsafe { device_context.RSSetViewports(Some(&viewport)) };

            unsafe { device_context.Draw(4, 0) };
        }

        unsafe { device_context.CopyResource(&staging_texture, render_target_texture) };

        let mapped_data = {
            let mut mapped_data = D3D11_MAPPED_SUBRESOURCE::default();
            unsafe {
                device_context.Map(
                    &staging_texture,
                    0,
                    D3D11_MAP_READ,
                    0,
                    Some(&mut mapped_data),
                )
            }?;
            mapped_data
        };
        let mut rasterized =
            vec![0u8; (bitmap_size.width.0 as u32 * bitmap_size.height.0 as u32 * 4) as usize];

        for y in 0..bitmap_size.height.0 as usize {
            let width = bitmap_size.width.0 as usize;
            unsafe {
                std::ptr::copy_nonoverlapping::<u8>(
                    (mapped_data.pData as *const u8).byte_add(mapped_data.RowPitch as usize * y),
                    rasterized
                        .as_mut_ptr()
                        .byte_add(width * y * std::mem::size_of::<u32>()),
                    width * std::mem::size_of::<u32>(),
                )
            };
        }

        // Release the mapping now that the rows have been copied out; leaving `staging_texture`
        // mapped would leak the mapping and keep the resource pinned for later reuse.
        unsafe { device_context.Unmap(&staging_texture, 0) };

        // Convert from premultiplied to straight alpha
        for chunk in rasterized.chunks_exact_mut(4) {
            let b = chunk[0] as f32;
            let g = chunk[1] as f32;
            let r = chunk[2] as f32;
            let a = chunk[3] as f32;
            if a > 0.0 {
                let inv_a = 255.0 / a;
                chunk[0] = (b * inv_a).clamp(0.0, 255.0) as u8;
                chunk[1] = (g * inv_a).clamp(0.0, 255.0) as u8;
                chunk[2] = (r * inv_a).clamp(0.0, 255.0) as u8;
            }
        }

        Ok(rasterized)
    }

    fn get_typographic_bounds(&self, font_id: FontId, glyph_id: GlyphId) -> Result<Bounds<f32>> {
        unsafe {
            let font = &self.fonts[font_id.0].font_face;
            let glyph_indices = [glyph_id.0 as u16];
            let mut metrics = [DWRITE_GLYPH_METRICS::default()];
            font.GetDesignGlyphMetrics(glyph_indices.as_ptr(), 1, metrics.as_mut_ptr(), false)?;

            let metrics = &metrics[0];
            let advance_width = metrics.advanceWidth as i32;
            let advance_height = metrics.advanceHeight as i32;
            let left_side_bearing = metrics.leftSideBearing;
            let right_side_bearing = metrics.rightSideBearing;
            let top_side_bearing = metrics.topSideBearing;
            let bottom_side_bearing = metrics.bottomSideBearing;
            let vertical_origin_y = metrics.verticalOriginY;

            let y_offset = vertical_origin_y + bottom_side_bearing - advance_height;
            let width = advance_width - (left_side_bearing + right_side_bearing);
            let height = advance_height - (top_side_bearing + bottom_side_bearing);

            Ok(Bounds {
                origin: Point {
                    x: left_side_bearing as f32,
                    y: y_offset as f32,
                },
                size: Size {
                    width: width as f32,
                    height: height as f32,
                },
            })
        }
    }

    fn all_font_names(&self, components: &DirectWriteComponents) -> Vec<String> {
        let mut result =
            get_font_names_from_collection(&self.system_font_collection, &components.locale);
        result.extend(get_font_names_from_collection(
            &self.custom_font_collection,
            &components.locale,
        ));
        result
    }

    fn handle_gpu_lost(&mut self, directx_devices: &DirectXDevices) -> Result<()> {
        try_to_recover_from_device_lost(|| {
            GPUState::new(directx_devices).context("Recreating GPU state for DirectWrite")
        })
        .map(|gpu_state| self.gpu_state = Some(gpu_state))
    }
}

struct GlyphLayerTexture {
    run_color: Rgba,
    bounds: Bounds<i32>,
    texture_view: ID3D11ShaderResourceView,
    // holding on to the texture to not RAII drop it
    _texture: ID3D11Texture2D,
}

impl GlyphLayerTexture {
    fn new(
        gpu_state: &GPUState,
        run_color: Rgba,
        bounds: Bounds<i32>,
        alpha_data: &[u8],
    ) -> Result<Self> {
        let texture_size = bounds.size;

        let desc = D3D11_TEXTURE2D_DESC {
            Width: texture_size.width as u32,
            Height: texture_size.height as u32,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_R8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
            CPUAccessFlags: 0,
            MiscFlags: 0,
        };

        let texture = {
            let mut texture: Option<ID3D11Texture2D> = None;
            unsafe {
                gpu_state
                    .device
                    .CreateTexture2D(&desc, None, Some(&mut texture))?
            };
            texture.unwrap()
        };
        let texture_view = {
            let mut view: Option<ID3D11ShaderResourceView> = None;
            unsafe {
                gpu_state
                    .device
                    .CreateShaderResourceView(&texture, None, Some(&mut view))?
            };
            view.unwrap()
        };

        unsafe {
            gpu_state.device_context.UpdateSubresource(
                &texture,
                0,
                None,
                alpha_data.as_ptr() as _,
                texture_size.width as u32,
                0,
            )
        };

        Ok(GlyphLayerTexture {
            run_color,
            bounds,
            texture_view,
            _texture: texture,
        })
    }
}

#[repr(C)]
struct GlyphLayerTextureParams {
    bounds: Bounds<i32>,
    run_color: Rgba,
    gamma_ratios: [f32; 4],
    grayscale_enhanced_contrast: f32,
    _pad: [f32; 3],
}

// KaminIDE patch: обработчик версии 1 — вертикальная раскладка строки
// (стоячее письмо, `vert`) зовёт ТОЛЬКО его; со старым интерфейсом Draw
// падает с DWRITE_E_TEXTRENDERERINCOMPATIBLE.
struct TextRendererWrapper(IDWriteTextRenderer1);

impl TextRendererWrapper {
    fn new(locale_str: HSTRING) -> Self {
        let inner = TextRenderer::new(locale_str);
        TextRendererWrapper(inner.into())
    }
}

#[implement(IDWriteTextRenderer1)]
struct TextRenderer {
    locale: HSTRING,
}

impl TextRenderer {
    fn new(locale: HSTRING) -> Self {
        TextRenderer { locale }
    }
}

struct RendererContext<'t, 'a, 'b> {
    text_system: &'t mut DirectWriteState,
    /// KaminIDE patch: the runs of the line, for the faces it was given.
    font_runs: &'a [FontRun],
    components: &'a DirectWriteComponents,
    index_converter: StringIndexConverter<'a>,
    runs: &'b mut Vec<ShapedRun>,
    /// KaminIDE patch: glyph runs the line draws at least (its shaping
    /// ranges); the empty list takes room for them, rounded to the power of
    /// two that doubling from empty would reach, at its first run. 0: grow.
    reserve: usize,
    /// KaminIDE patch: added to every glyph index (the line is a piece of a longer text).
    index_base: usize,
    width: f32,
    /// KaminIDE patch: utf16-участки, где продвижение глифа берётся из
    /// вертикальных метрик (`vert`, стоячее вертикальное письмо).
    vert_ranges: Vec<(u32, u32)>,
    /// KaminIDE patch: UTF-16 ranges of blank runs (`blank_runs`); their
    /// glyph runs add neither glyphs nor advance.
    blank_ranges: Vec<(u32, u32)>,
}

#[derive(Debug)]
struct ClusterAnalyzer<'t> {
    utf16_idx: usize,
    glyph_idx: usize,
    glyph_count: usize,
    cluster_map: &'t [u16],
}

impl<'t> ClusterAnalyzer<'t> {
    fn new(cluster_map: &'t [u16], glyph_count: usize) -> Self {
        ClusterAnalyzer {
            utf16_idx: 0,
            glyph_idx: 0,
            glyph_count,
            cluster_map,
        }
    }
}

impl Iterator for ClusterAnalyzer<'_> {
    type Item = (usize, usize);

    fn next(&mut self) -> Option<(usize, usize)> {
        if self.utf16_idx >= self.cluster_map.len() {
            return None; // No more clusters
        }
        let start_utf16_idx = self.utf16_idx;
        let current_glyph = self.cluster_map[start_utf16_idx] as usize;

        // Find the end of current cluster (where glyph index changes)
        let mut end_utf16_idx = start_utf16_idx + 1;
        while end_utf16_idx < self.cluster_map.len()
            && self.cluster_map[end_utf16_idx] as usize == current_glyph
        {
            end_utf16_idx += 1;
        }

        let utf16_len = end_utf16_idx - start_utf16_idx;

        // Calculate glyph count for this cluster
        let next_glyph = if end_utf16_idx < self.cluster_map.len() {
            self.cluster_map[end_utf16_idx] as usize
        } else {
            self.glyph_count
        };

        let glyph_count = next_glyph - current_glyph;

        // Update state for next call
        self.utf16_idx = end_utf16_idx;
        self.glyph_idx = next_glyph;

        Some((utf16_len, glyph_count))
    }
}

#[allow(non_snake_case)]
impl IDWritePixelSnapping_Impl for TextRenderer_Impl {
    fn IsPixelSnappingDisabled(
        &self,
        _clientdrawingcontext: *const ::core::ffi::c_void,
    ) -> windows::core::Result<BOOL> {
        Ok(BOOL(0))
    }

    fn GetCurrentTransform(
        &self,
        _clientdrawingcontext: *const ::core::ffi::c_void,
        transform: *mut DWRITE_MATRIX,
    ) -> windows::core::Result<()> {
        unsafe {
            *transform = DWRITE_MATRIX {
                m11: 1.0,
                m12: 0.0,
                m21: 0.0,
                m22: 1.0,
                dx: 0.0,
                dy: 0.0,
            };
        }
        Ok(())
    }

    fn GetPixelsPerDip(
        &self,
        _clientdrawingcontext: *const ::core::ffi::c_void,
    ) -> windows::core::Result<f32> {
        Ok(1.0)
    }
}

#[allow(non_snake_case)]
impl IDWriteTextRenderer_Impl for TextRenderer_Impl {
    fn DrawGlyphRun(
        &self,
        clientdrawingcontext: *const ::core::ffi::c_void,
        _baselineoriginx: f32,
        _baselineoriginy: f32,
        _measuringmode: DWRITE_MEASURING_MODE,
        glyphrun: *const DWRITE_GLYPH_RUN,
        glyphrundescription: *const DWRITE_GLYPH_RUN_DESCRIPTION,
        _clientdrawingeffect: windows::core::Ref<windows::core::IUnknown>,
    ) -> windows::core::Result<()> {
        // KaminIDE patch: MSDN допускает NULL в glyphRunDescription (и сам
        // прогон) — разыменование без проверки было бы AV на чужом шрифте.
        if glyphrun.is_null() || glyphrundescription.is_null() {
            return Ok(());
        }
        let glyphrun = unsafe { &*glyphrun };
        let glyph_count = glyphrun.glyphCount as usize;
        if glyph_count == 0 {
            return Ok(());
        }
        let desc = unsafe { &*glyphrundescription };
        let context = unsafe { &mut *(clientdrawingcontext.cast::<RendererContext>().cast_mut()) };
        if blank_runs::in_blank(&context.blank_ranges, desc.textPosition) {
            return Ok(());
        }
        let Some(font_face) = glyphrun.fontFace.as_ref() else {
            return Ok(());
        };
        // KaminIDE patch: cast не «не может упасть» — на удалённом или
        // экзотическом шрифте лучше молча пропустить прогон, чем уронить всю
        // раскладку строки (upstream возвращает здесь ошибку).
        let Ok(font_face) = &font_face.cast::<IDWriteFontFace3>() else {
            return Ok(());
        };

        let font_face_key = font_face.cast::<IUnknown>().unwrap().as_raw().addr();
        let font_id = match context.text_system.font_info_cache.get(&font_face_key) {
            Some(&(font_id, _)) => font_id,
            // in some circumstances, we might be getting served a FontFace that we did not create ourselves
            // so create a new font from it and cache it accordingly. The usual culprit here seems to be Segoe UI Symbol
            None => {
                // KaminIDE patch: грань, которую не удалось сопоставить
                // шрифту, пропускается (как прежде), а не роняет раскладку.
                let Some(font) = font_face_to_font(font_face, &self.locale) else {
                    return Ok(());
                };
                let known = context
                    .text_system
                    .instance_of(context.font_runs, font_face)
                    .or_else(|| context.text_system.font_to_font_id.get(&font).copied());
                let font_id = match known {
                    Some(font_id) => font_id,
                    None => {
                        let Some(font_id) = context
                            .text_system
                            .select_and_cache_font(context.components, &font)
                        else {
                            return Ok(());
                        };
                        font_id
                    }
                };
                context
                    .text_system
                    .font_info_cache
                    .insert(font_face_key, (font_id, font_face.clone()));
                font_id
            }
        };

        let color_font = unsafe { font_face.IsColorFont().as_bool() };

        let glyph_ids = unsafe {
            slice_from_nullable(
                glyphrun.glyphIndices,
                glyph_count,
                "DirectWrite returned a null glyph indices array",
            )?
        };
        let glyph_advances = unsafe {
            slice_from_nullable(
                glyphrun.glyphAdvances,
                glyph_count,
                "DirectWrite returned a null glyph advances array",
            )?
        };
        // KaminIDE patch: стоячее вертикальное письмо (`vert`) продвигается
        // вертикальной метрикой глифа — advanceHeight подставленного глифа
        // (css-writing-modes-3 §7.3). Горизонтальный advance у вертикальных
        // форм бывает совсем другим (тестовый шрифт WPT: 1em против 0.25em).
        let vert = context
            .vert_ranges
            .iter()
            .any(|&(start, len)| desc.textPosition >= start && desc.textPosition < start + len);
        let vert_advances: Option<Vec<f32>> = if vert {
            let mut m: DWRITE_FONT_METRICS1 = unsafe { std::mem::zeroed() };
            unsafe { font_face.GetMetrics(&mut m) };
            let upem = (m.Base.designUnitsPerEm as f32).max(1.0);
            let scale = glyphrun.fontEmSize / upem;
            let mut gm = vec![DWRITE_GLYPH_METRICS::default(); glyph_count];
            unsafe {
                font_face.GetDesignGlyphMetrics(
                    glyphrun.glyphIndices,
                    glyph_count as u32,
                    gm.as_mut_ptr(),
                    false,
                )
            }
            .ok()
            .map(|_| {
                gm.iter()
                    .map(|g| g.advanceHeight as f32 * scale)
                    .collect()
            })
        } else {
            None
        };
        let glyph_offsets = unsafe {
            slice_from_nullable(
                glyphrun.glyphOffsets,
                glyph_count,
                "DirectWrite returned a null glyph offsets array",
            )?
        };
        let cluster_map = unsafe {
            slice_from_nullable(
                desc.clusterMap,
                desc.stringLength as usize,
                "DirectWrite returned a null cluster map",
            )?
        };

        let cluster_analyzer = ClusterAnalyzer::new(cluster_map, glyph_count);
        let mut utf16_idx = desc.textPosition as usize;
        let mut glyph_idx = 0;
        let mut glyphs = Vec::with_capacity(glyph_count);
        for (cluster_utf16_len, cluster_glyph_count) in cluster_analyzer {
            context.index_converter.advance_to_utf16_ix(utf16_idx);
            utf16_idx += cluster_utf16_len;
            // KaminIDE patch: знак-указание своего изображения не имеет.
            // Форму соседних букв он уже определил (соединитель, разделитель
            // направления), но шрифт его чаще всего не содержит — и подмена
            // рисует пустой квадрат, раздвигая строку. Так же поступает
            // HarfBuzz, а за ним и браузеры.
            let ignorable = context.index_converter.text[context.index_converter.utf8_ix..]
                .chars()
                .next()
                .is_some_and(is_default_ignorable);
            if ignorable {
                glyph_idx += cluster_glyph_count;
                continue;
            }
            for (cluster_glyph_idx, glyph_id) in glyph_ids
                [glyph_idx..(glyph_idx + cluster_glyph_count)]
                .iter()
                .enumerate()
            {
                let id = GlyphId(*glyph_id as u32);
                let is_emoji =
                    color_font && is_color_glyph(font_face, id, &context.components.factory);
                let this_glyph_idx = glyph_idx + cluster_glyph_idx;
                glyphs.push(ShapedGlyph {
                    id,
                    position: point(
                        px(context.width + glyph_offsets[this_glyph_idx].advanceOffset),
                        // upstream: вертикальное смещение глифа (огласовки, метки).
                        // KaminIDE patch: у стоячего вертикального письма смещение
                        // относится к вертикальной оси — в горизонтальную строку
                        // его не переносим.
                        if vert {
                            px(0.0)
                        } else {
                            px(-glyph_offsets[this_glyph_idx].ascenderOffset)
                        },
                    ),
                    index: context.index_converter.utf8_ix + context.index_base,
                    is_emoji,
                });
                context.width += vert_advances
                    .as_ref()
                    .map_or(glyph_advances[this_glyph_idx], |v| v[this_glyph_idx]);
            }
            glyph_idx += cluster_glyph_count;
        }
        if context.reserve > 0 && context.runs.capacity() == 0 {
            context
                .runs
                .reserve_exact(context.reserve.next_power_of_two().max(4));
        }
        // KaminIDE patch: кегль прогона знает сам прогон глифов.
        context.runs.push(ShapedRun {
            font_id,
            glyphs,
            font_size: px(glyphrun.fontEmSize),
        });
        Ok(())
    }

    fn DrawUnderline(
        &self,
        _clientdrawingcontext: *const ::core::ffi::c_void,
        _baselineoriginx: f32,
        _baselineoriginy: f32,
        _underline: *const DWRITE_UNDERLINE,
        _clientdrawingeffect: windows::core::Ref<windows::core::IUnknown>,
    ) -> windows::core::Result<()> {
        Err(windows::core::Error::new(
            E_NOTIMPL,
            "DrawUnderline unimplemented",
        ))
    }

    fn DrawStrikethrough(
        &self,
        _clientdrawingcontext: *const ::core::ffi::c_void,
        _baselineoriginx: f32,
        _baselineoriginy: f32,
        _strikethrough: *const DWRITE_STRIKETHROUGH,
        _clientdrawingeffect: windows::core::Ref<windows::core::IUnknown>,
    ) -> windows::core::Result<()> {
        Err(windows::core::Error::new(
            E_NOTIMPL,
            "DrawStrikethrough unimplemented",
        ))
    }

    fn DrawInlineObject(
        &self,
        _clientdrawingcontext: *const ::core::ffi::c_void,
        _originx: f32,
        _originy: f32,
        _inlineobject: windows::core::Ref<IDWriteInlineObject>,
        _issideways: BOOL,
        _isrighttoleft: BOOL,
        _clientdrawingeffect: windows::core::Ref<windows::core::IUnknown>,
    ) -> windows::core::Result<()> {
        Err(windows::core::Error::new(
            E_NOTIMPL,
            "DrawInlineObject unimplemented",
        ))
    }
}

// KaminIDE patch: версия 1 — те же действия, угол ориентации глифа не
// используется: поворот колонки делает сама отрисовка HTML (VerticalText),
// одинаково для теста и эталона.
#[allow(non_snake_case)]
impl IDWriteTextRenderer1_Impl for TextRenderer_Impl {
    fn DrawGlyphRun(
        &self,
        clientdrawingcontext: *const ::core::ffi::c_void,
        baselineoriginx: f32,
        baselineoriginy: f32,
        _orientationangle: DWRITE_GLYPH_ORIENTATION_ANGLE,
        measuringmode: DWRITE_MEASURING_MODE,
        glyphrun: *const DWRITE_GLYPH_RUN,
        glyphrundescription: *const DWRITE_GLYPH_RUN_DESCRIPTION,
        clientdrawingeffect: windows::core::Ref<windows::core::IUnknown>,
    ) -> windows::core::Result<()> {
        IDWriteTextRenderer_Impl::DrawGlyphRun(
            self,
            clientdrawingcontext,
            baselineoriginx,
            baselineoriginy,
            measuringmode,
            glyphrun,
            glyphrundescription,
            clientdrawingeffect,
        )
    }

    fn DrawUnderline(
        &self,
        clientdrawingcontext: *const ::core::ffi::c_void,
        baselineoriginx: f32,
        baselineoriginy: f32,
        _orientationangle: DWRITE_GLYPH_ORIENTATION_ANGLE,
        underline: *const DWRITE_UNDERLINE,
        clientdrawingeffect: windows::core::Ref<windows::core::IUnknown>,
    ) -> windows::core::Result<()> {
        IDWriteTextRenderer_Impl::DrawUnderline(
            self,
            clientdrawingcontext,
            baselineoriginx,
            baselineoriginy,
            underline,
            clientdrawingeffect,
        )
    }

    fn DrawStrikethrough(
        &self,
        clientdrawingcontext: *const ::core::ffi::c_void,
        baselineoriginx: f32,
        baselineoriginy: f32,
        _orientationangle: DWRITE_GLYPH_ORIENTATION_ANGLE,
        strikethrough: *const DWRITE_STRIKETHROUGH,
        clientdrawingeffect: windows::core::Ref<windows::core::IUnknown>,
    ) -> windows::core::Result<()> {
        IDWriteTextRenderer_Impl::DrawStrikethrough(
            self,
            clientdrawingcontext,
            baselineoriginx,
            baselineoriginy,
            strikethrough,
            clientdrawingeffect,
        )
    }

    fn DrawInlineObject(
        &self,
        clientdrawingcontext: *const ::core::ffi::c_void,
        originx: f32,
        originy: f32,
        _orientationangle: DWRITE_GLYPH_ORIENTATION_ANGLE,
        inlineobject: windows::core::Ref<IDWriteInlineObject>,
        issideways: BOOL,
        isrighttoleft: BOOL,
        clientdrawingeffect: windows::core::Ref<windows::core::IUnknown>,
    ) -> windows::core::Result<()> {
        IDWriteTextRenderer_Impl::DrawInlineObject(
            self,
            clientdrawingcontext,
            originx,
            originy,
            inlineobject,
            issideways,
            isrighttoleft,
            clientdrawingeffect,
        )
    }
}

/// Interprets an optional DirectWrite array pointer as a slice, treating a
/// null pointer with a zero length as an empty slice. A null pointer with a
/// nonzero length fails with `null_error_message`.
///
/// # Safety
///
/// When `ptr` is non-null, the caller must guarantee that it points to a valid
/// array of at least `len` elements that outlives the returned slice.
unsafe fn slice_from_nullable<'a, T>(
    ptr: *const T,
    len: usize,
    null_error_message: &str,
) -> windows::core::Result<&'a [T]> {
    if ptr.is_null() {
        if len != 0 {
            return Err(Error::new(E_INVALIDARG, null_error_message));
        }
        Ok(&[])
    } else {
        Ok(unsafe { std::slice::from_raw_parts(ptr, len) })
    }
}

struct StringIndexConverter<'a> {
    text: &'a str,
    utf8_ix: usize,
    utf16_ix: usize,
}

impl<'a> StringIndexConverter<'a> {
    fn new(text: &'a str) -> Self {
        Self {
            text,
            utf8_ix: 0,
            utf16_ix: 0,
        }
    }

    #[allow(dead_code)]
    fn advance_to_utf8_ix(&mut self, utf8_target: usize) {
        for (ix, c) in self.text[self.utf8_ix..].char_indices() {
            if self.utf8_ix + ix >= utf8_target {
                self.utf8_ix += ix;
                return;
            }
            self.utf16_ix += c.len_utf16();
        }
        self.utf8_ix = self.text.len();
    }

    fn advance_to_utf16_ix(&mut self, utf16_target: usize) {
        for (ix, c) in self.text[self.utf8_ix..].char_indices() {
            if self.utf16_ix >= utf16_target {
                self.utf8_ix += ix;
                return;
            }
            self.utf16_ix += c.len_utf16();
        }
        self.utf8_ix = self.text.len();
    }
}

fn font_style_to_dwrite(style: FontStyle) -> DWRITE_FONT_STYLE {
    match style {
        FontStyle::Normal => DWRITE_FONT_STYLE_NORMAL,
        FontStyle::Italic => DWRITE_FONT_STYLE_ITALIC,
        FontStyle::Oblique => DWRITE_FONT_STYLE_OBLIQUE,
    }
}

fn font_style_from_dwrite(value: DWRITE_FONT_STYLE) -> FontStyle {
    match value.0 {
        0 => FontStyle::Normal,
        1 => FontStyle::Italic,
        2 => FontStyle::Oblique,
        _ => unreachable!(),
    }
}

fn font_weight_to_dwrite(weight: FontWeight) -> DWRITE_FONT_WEIGHT {
    DWRITE_FONT_WEIGHT(weight.0 as i32)
}

fn font_weight_from_dwrite(value: DWRITE_FONT_WEIGHT) -> FontWeight {
    FontWeight(value.0 as f32)
}

fn get_font_names_from_collection(
    collection: &IDWriteFontCollection1,
    locale: &HSTRING,
) -> Vec<String> {
    unsafe {
        let mut result = Vec::new();
        let family_count = collection.GetFontFamilyCount();
        for index in 0..family_count {
            let Some(font_family) = collection.GetFontFamily(index).log_err() else {
                continue;
            };
            let Some(localized_family_name) = font_family.GetFamilyNames().log_err() else {
                continue;
            };
            let Some(family_name) = get_name(localized_family_name, locale).log_err() else {
                continue;
            };
            result.push(family_name);
        }

        result
    }
}

/// KaminIDE patch: PostScript-имя грани — ключ физической грани (у
/// синтетических bold/oblique оно то же) и признак тестового шрифта Ahem.
/// upstream убрал эту функцию вместе с `FontIdentifier`.
fn get_postscript_name(font_face: &IDWriteFontFace3, locale: &HSTRING) -> Result<String> {
    let mut info = None;
    let mut exists = BOOL(0);
    unsafe {
        font_face.GetInformationalStrings(
            DWRITE_INFORMATIONAL_STRING_POSTSCRIPT_NAME,
            &mut info,
            &mut exists,
        )?
    };
    let Some(info) = info.filter(|_| exists.as_bool()) else {
        anyhow::bail!("No postscript name found for font face");
    };
    get_name(info, locale)
}

fn font_face_to_font(font_face: &IDWriteFontFace3, locale: &HSTRING) -> Option<Font> {
    let localized_family_name = unsafe { font_face.GetFamilyNames().log_err() }?;
    let family_name = get_name(localized_family_name, locale).log_err()?;
    let weight = unsafe { font_face.GetWeight() };
    let style = unsafe { font_face.GetStyle() };
    Some(Font {
        family: family_name.into(),
        features: FontFeatures::default(),
        weight: font_weight_from_dwrite(weight),
        style: font_style_from_dwrite(style),
        stretch: FontStretch::default(),
        variations: FontVariations::default(),
        fallbacks: None,
    })
}

// https://learn.microsoft.com/en-us/windows/win32/api/dwrite/ne-dwrite-dwrite_font_feature_tag
fn apply_font_features(
    direct_write_features: &IDWriteTypography,
    features: &FontFeatures,
) -> Result<()> {
    let tag_values = features.tag_value_list();

    // All of these features are enabled by default by DirectWrite.
    // If you want to (and can) peek into the source of DirectWrite
    let mut feature_liga = make_direct_write_feature("liga", 1);
    let mut feature_clig = make_direct_write_feature("clig", 1);
    let mut feature_calt = make_direct_write_feature("calt", 1);

    for (tag, value) in tag_values {
        if tag.as_str() == "liga" && *value == 0 {
            feature_liga.parameter = 0;
            continue;
        }
        if tag.as_str() == "clig" && *value == 0 {
            feature_clig.parameter = 0;
            continue;
        }
        if tag.as_str() == "calt" && *value == 0 {
            feature_calt.parameter = 0;
            continue;
        }

        unsafe {
            direct_write_features.AddFontFeature(make_direct_write_feature(tag, *value))?;
        }
    }
    unsafe {
        direct_write_features.AddFontFeature(feature_liga)?;
        direct_write_features.AddFontFeature(feature_clig)?;
        direct_write_features.AddFontFeature(feature_calt)?;
    }

    Ok(())
}

#[inline]
const fn make_direct_write_feature(feature_name: &str, parameter: u32) -> DWRITE_FONT_FEATURE {
    let tag = make_direct_write_tag(feature_name);
    DWRITE_FONT_FEATURE {
        nameTag: tag,
        parameter,
    }
}

#[inline]
const fn make_open_type_tag(tag_name: &str) -> u32 {
    let bytes = tag_name.as_bytes();
    debug_assert!(bytes.len() == 4);
    u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
}

#[inline]
const fn make_direct_write_tag(tag_name: &str) -> DWRITE_FONT_FEATURE_TAG {
    DWRITE_FONT_FEATURE_TAG(make_open_type_tag(tag_name))
}

#[inline]
fn get_name(string: IDWriteLocalizedStrings, locale: &HSTRING) -> Result<String> {
    let mut locale_name_index = 0u32;
    let mut exists = BOOL(0);
    unsafe { string.FindLocaleName(locale, &mut locale_name_index, &mut exists as _)? };
    if !exists.as_bool() {
        unsafe {
            string.FindLocaleName(
                DEFAULT_LOCALE_NAME,
                &mut locale_name_index as _,
                &mut exists as _,
            )?
        };
        anyhow::ensure!(exists.as_bool(), "No localised string for {locale}");
    }

    let name_length = unsafe { string.GetStringLength(locale_name_index) }? as usize;
    let mut name_vec = vec![0u16; name_length + 1];
    unsafe {
        string.GetString(locale_name_index, &mut name_vec)?;
    }

    Ok(String::from_utf16_lossy(&name_vec[..name_length]))
}

fn get_system_subpixel_rendering() -> bool {
    let mut value = c_uint::default();
    let result = unsafe {
        SystemParametersInfoW(
            SPI_GETFONTSMOOTHINGTYPE,
            0,
            Some((&mut value) as *mut c_uint as *mut c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS::default(),
        )
    };
    if result.log_err().is_some() {
        value == FE_FONTSMOOTHINGCLEARTYPE
    } else {
        true
    }
}

fn get_system_ui_font_name() -> SharedString {
    unsafe {
        let mut info: LOGFONTW = std::mem::zeroed();
        let font_family = if SystemParametersInfoW(
            SPI_GETICONTITLELOGFONT,
            std::mem::size_of::<LOGFONTW>() as u32,
            Some(&mut info as *mut _ as _),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
        .log_err()
        .is_none()
        {
            // https://learn.microsoft.com/en-us/windows/win32/uxguide/vis-fonts
            // Segoe UI is the Windows font intended for user interface text strings.
            "Segoe UI".into()
        } else {
            let font_name = String::from_utf16_lossy(&info.lfFaceName);
            font_name.trim_matches(char::from(0)).to_owned().into()
        };
        log::info!("Use {} as UI font.", font_family);
        font_family
    }
}

// One would think that with newer DirectWrite method: IDWriteFontFace4::GetGlyphImageFormats
// but that doesn't seem to work for some glyphs, say ❤
fn is_color_glyph(
    font_face: &IDWriteFontFace3,
    glyph_id: GlyphId,
    factory: &IDWriteFactory5,
) -> bool {
    let glyph_run = DWRITE_GLYPH_RUN {
        fontFace: ManuallyDrop::new(Some(unsafe { std::ptr::read(&****font_face) })),
        fontEmSize: 14.0,
        glyphCount: 1,
        glyphIndices: &(glyph_id.0 as u16),
        glyphAdvances: &0.0,
        glyphOffsets: &DWRITE_GLYPH_OFFSET {
            advanceOffset: 0.0,
            ascenderOffset: 0.0,
        },
        isSideways: BOOL(0),
        bidiLevel: 0,
    };
    unsafe {
        factory.TranslateColorGlyphRun(
            Vector2::default(),
            &glyph_run as _,
            None,
            DWRITE_GLYPH_IMAGE_FORMATS_COLR
                | DWRITE_GLYPH_IMAGE_FORMATS_SVG
                | DWRITE_GLYPH_IMAGE_FORMATS_PNG
                | DWRITE_GLYPH_IMAGE_FORMATS_JPEG
                | DWRITE_GLYPH_IMAGE_FORMATS_PREMULTIPLIED_B8G8R8A8,
            DWRITE_MEASURING_MODE_NATURAL,
            None,
            0,
        )
    }
    .is_ok()
}

const DEFAULT_LOCALE_NAME: PCWSTR = windows::core::w!("en-US");

#[cfg(test)]
mod tests {
    use super::{DirectWriteState, DirectWriteTextSystem, GPUState, GlyphLayerTexture};
    use crate::direct_write::ClusterAnalyzer;
    use crate::directx_devices::DirectXDevices;
    use anyhow::Result;
    use gpui::{
        DevicePixels, Font, PlatformTextSystem, RenderGlyphParams, Rgba, bounds, point, px, size,
    };
    use std::ffi::c_void;
    use windows::Win32::Graphics::Direct3D11::{
        D3D11_BIND_RENDER_TARGET, D3D11_RENDER_TARGET_VIEW_DESC, D3D11_RENDER_TARGET_VIEW_DESC_0,
        D3D11_RTV_DIMENSION_TEXTURE2D, D3D11_SUBRESOURCE_DATA, D3D11_TEX2D_RTV,
        D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT,
    };
    use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};

    #[test]
    fn test_cluster_map() {
        let cluster_map = [0];
        let mut analyzer = ClusterAnalyzer::new(&cluster_map, 1);
        let next = analyzer.next();
        assert_eq!(next, Some((1, 1)));
        let next = analyzer.next();
        assert_eq!(next, None);

        let cluster_map = [0, 1, 2];
        let mut analyzer = ClusterAnalyzer::new(&cluster_map, 3);
        let next = analyzer.next();
        assert_eq!(next, Some((1, 1)));
        let next = analyzer.next();
        assert_eq!(next, Some((1, 1)));
        let next = analyzer.next();
        assert_eq!(next, Some((1, 1)));
        let next = analyzer.next();
        assert_eq!(next, None);
        // 👨‍👩‍👧‍👦👩‍💻
        let cluster_map = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 4, 4, 4, 4];
        let mut analyzer = ClusterAnalyzer::new(&cluster_map, 5);
        let next = analyzer.next();
        assert_eq!(next, Some((11, 4)));
        let next = analyzer.next();
        assert_eq!(next, Some((5, 1)));
        let next = analyzer.next();
        assert_eq!(next, None);
        // 👩‍💻
        let cluster_map = [0, 0, 0, 0, 0];
        let mut analyzer = ClusterAnalyzer::new(&cluster_map, 1);
        let next = analyzer.next();
        assert_eq!(next, Some((5, 1)));
        let next = analyzer.next();
        assert_eq!(next, None);
    }

    /// KaminIDE patch: `font-size: 0` text shapes as blank runs (`blank_runs`).
    #[test]
    fn zero_size_runs_shape_blank() -> Result<()> {
        use gpui::FontRun;
        let text_system = DirectWriteTextSystem::new(None)?;
        let font_id = text_system.font_id(&Font {
            family: "Arial".into(),
            ..Default::default()
        })?;
        let run = |len: usize, size: f32| FontRun {
            break_ligatures: false,
            len,
            font_id,
            font_size: px(size),
        };
        let all_blank = text_system.layout_line("abcd", px(0.), &[run(4, 0.)]);
        assert_eq!(all_blank.width, px(0.));
        assert_eq!((all_blank.ascent, all_blank.descent), (px(0.), px(0.)));
        assert!(all_blank.runs.is_empty());
        assert_eq!(all_blank.len, 4);

        let glyphs = |line: &gpui::LineLayout| -> Vec<usize> {
            let runs = line.runs.iter();
            runs.flat_map(|r| r.glyphs.iter().map(|g| g.index)).collect()
        };
        let ab = text_system.layout_line("ab", px(16.), &[run(2, 16.)]);
        let ef = text_system.layout_line("ef", px(16.), &[run(2, 16.)]);
        let mixed =
            text_system.layout_line("abcdef", px(16.), &[run(2, 16.), run(2, 0.), run(2, 16.)]);
        assert_eq!(glyphs(&mixed), vec![0, 1, 4, 5]);
        assert!((mixed.width - (ab.width + ef.width)).abs() < px(0.01));
        assert_eq!((mixed.ascent, mixed.descent), (ab.ascent, ab.descent));
        // The `e` starts where `b` ends: the blank run adds no advance.
        let e = mixed.runs.iter().flat_map(|r| &r.glyphs).nth(2).unwrap();
        assert!((e.position.x - ab.width).abs() < px(0.01));

        let leading = text_system.layout_line("cdab", px(0.), &[run(2, 0.), run(2, 16.)]);
        assert_eq!(glyphs(&leading), vec![2, 3]);
        assert!((leading.width - ab.width).abs() < px(0.01));
        Ok(())
    }

    #[test]
    fn color_emoji_rasterization_is_stable_across_batches() -> Result<()> {
        let devices = DirectXDevices::new()?;
        let text_system = DirectWriteTextSystem::new(Some(&devices))?;

        let font = Font {
            family: "Segoe UI Emoji".into(),
            ..Default::default()
        };
        let font_id = text_system.font_id(&font)?;

        let mut params_list = Vec::new();
        for ch in ['🫠', '🥹', '🧗', '🏋', '🚀', '🥺'] {
            let Some(glyph_id) = text_system.glyph_for_char(font_id, ch) else {
                log::info!("no glyph found for {ch}");
                continue;
            };
            let params = RenderGlyphParams {
                font_id,
                glyph_id,
                font_size: px(48.0),
                subpixel_variant: point(0u8, 0u8),
                scale_factor: 1.0,
                is_emoji: true,
                subpixel_rendering: false,
                dilation: 0,
            };
            let raster_bounds = text_system.glyph_raster_bounds(&params)?;
            if raster_bounds.size.width.0 == 0 || raster_bounds.size.height.0 == 0 {
                log::info!("raster bounds are empty for {ch}");
                continue;
            }
            params_list.push((params, raster_bounds));
        }
        assert!(!params_list.is_empty());

        let first: Vec<_> = params_list
            .iter()
            .map(|(params, bounds)| text_system.rasterize_glyph(params, *bounds))
            .collect::<Result<_>>()?;

        // Churn the texture heap with further rasterization passes. If the color
        // compositing leaks leftover texture data (the render target is not cleared),
        // the second batch can pick up different contents and differ from the first.
        // With an explicit clear both batches are deterministic and identical.
        for _ in 0..3 {
            for (params, bounds) in &params_list {
                text_system.rasterize_glyph(params, *bounds)?;
            }
        }
        let second: Vec<_> = params_list
            .iter()
            .map(|(params, bounds)| text_system.rasterize_glyph(params, *bounds))
            .collect::<Result<_>>()?;

        assert_eq!(
            first, second,
            "color glyph rasterization changed between batches; \
             render target contents are leaking into the glyph bitmaps"
        );
        Ok(())
    }

    #[test]
    fn color_emoji_composites_over_cleared_texture() -> Result<()> {
        let devices = DirectXDevices::new()?;
        let gpu_state = GPUState::new(&devices)?;

        const SIZE: u32 = 32;
        // Seed the render target with solid red so that any texel which the
        // compositing pass fails to clear/overwrite remains identifiable after
        // the readback.
        let poison = {
            let mut v = vec![0u8; (SIZE * SIZE * 4) as usize];
            for pixel in v.chunks_exact_mut(4) {
                pixel[2] = 255;
                pixel[3] = 255;
            }
            v
        };
        let desc = D3D11_TEXTURE2D_DESC {
            Width: SIZE,
            Height: SIZE,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
            CPUAccessFlags: 0,
            MiscFlags: 0,
        };
        let initial_data = D3D11_SUBRESOURCE_DATA {
            pSysMem: poison.as_ptr() as *const c_void,
            SysMemPitch: SIZE * 4,
            SysMemSlicePitch: 0,
        };
        let texture = unsafe {
            let mut texture = None;
            gpu_state
                .device
                .CreateTexture2D(&desc, Some(&initial_data), Some(&mut texture))?;
            texture.unwrap()
        };
        let render_target_view = unsafe {
            let desc = D3D11_RENDER_TARGET_VIEW_DESC {
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                ViewDimension: D3D11_RTV_DIMENSION_TEXTURE2D,
                Anonymous: D3D11_RENDER_TARGET_VIEW_DESC_0 {
                    Texture2D: D3D11_TEX2D_RTV { MipSlice: 0 },
                },
            };
            let mut rtv = None;
            gpu_state
                .device
                .CreateRenderTargetView(&texture, Some(&desc), Some(&mut rtv))?;
            rtv.unwrap()
        };

        // A single opaque layer in the top-left corner; the bottom-right corner
        // of the texture is covered by no layer at all.
        let layer_alpha = vec![255u8; 4 * 4];
        let layer = GlyphLayerTexture::new(
            &gpu_state,
            Rgba {
                r: 1.0,
                g: 1.0,
                b: 1.0,
                a: 1.0,
            },
            bounds(point(0, 0), size(4, 4)),
            &layer_alpha,
        )?;

        let rasterized = DirectWriteState::composite_color_layers(
            &gpu_state,
            std::slice::from_ref(&layer),
            size(DevicePixels(SIZE as i32), DevicePixels(SIZE as i32)),
            &texture,
            &Some(render_target_view),
        )?;

        let corner = (SIZE as usize - 1 + (SIZE as usize - 1) * SIZE as usize) * 4;
        assert_eq!(
            &rasterized[corner..corner + 4],
            &[0, 0, 0, 0],
            "uncovered texel retained the poison from the uninitialized render target"
        );
        Ok(())
    }
}

/// KaminIDE patch: ступень ширины начертания в термины DirectWrite.
fn to_dwrite_stretch(stretch: FontStretch) -> DWRITE_FONT_STRETCH {
    use FontStretch as S;
    match stretch {
        S::UltraCondensed => DWRITE_FONT_STRETCH_ULTRA_CONDENSED,
        S::ExtraCondensed => DWRITE_FONT_STRETCH_EXTRA_CONDENSED,
        S::Condensed => DWRITE_FONT_STRETCH_CONDENSED,
        S::SemiCondensed => DWRITE_FONT_STRETCH_SEMI_CONDENSED,
        S::Normal => DWRITE_FONT_STRETCH_NORMAL,
        S::SemiExpanded => DWRITE_FONT_STRETCH_SEMI_EXPANDED,
        S::Expanded => DWRITE_FONT_STRETCH_EXPANDED,
        S::ExtraExpanded => DWRITE_FONT_STRETCH_EXTRA_EXPANDED,
        S::UltraExpanded => DWRITE_FONT_STRETCH_ULTRA_EXPANDED,
    }
}
