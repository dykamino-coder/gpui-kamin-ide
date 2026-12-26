//! CSS-операнды группы font; значение за общим COW-указателем.
use crate::style::values::value::Len;

/// The metric shift of a cascaded `font-size-adjust: <metric> from-font`
/// (`InheritedFont::font_size_adjust`): metrics 0–4 become 8–12.
pub const SIZE_ADJUST_FROM_FONT: u8 = 8;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct InheritedFont {
    pub font_size: Option<Len>,
    pub font_weight: Option<u16>,
    pub italic: Option<bool>,
    /// `font-style: oblique` отдельно от `italic`: набору наклон один
    /// (`italic` держит оба), а подбору лица это РАЗНЫЕ запросы (css-fonts-4
    /// §font-style-matching) — от выбранного лица зависит `size-adjust`
    /// (`fonts::size_adjust`, `italic-oblique-fallback`).
    pub oblique: Option<bool>,
    /// Requested oblique angle in degrees, inherited with font-style.
    pub font_oblique_angle: Option<f32>,
    /// Synthesis is allowed for oblique requests, but not italic fallback.
    pub font_oblique_only: Option<bool>,
    pub line_height: Option<Len>,
    pub monospace: Option<bool>,
    /// First available family supplies font-relative metrics.
    pub font_family: Option<String>,
    pub font_families: Option<Vec<String>>,
    /// `font-stretch` — ширина начертания в процентах от обычной.
    ///
    /// Это НЕ возможность OpenType: узкое начертание — отдельный шрифт
    /// семейства, и выбирается он при подборе.
    pub font_stretch: Option<f32>,
    /// `font-size-adjust` (css-fonts-5): the metric (0 ex-height, 1 cap-height,
    /// 2 ch-width, 3 ic-width, 4 ic-height; `u8::MAX` is `none`) and the wanted
    /// share of the font size. A cascaded `from-font` is the metric shifted by
    /// `SIZE_ADJUST_FROM_FONT` with share 0; the computed-value stage resolves
    /// it to a number. The value equals itself (no `NaN`), otherwise two equal
    /// styles would differ in every comparison. Inherited.
    pub font_size_adjust: Option<(u8, f32)>,
    /// Действующий зум («effective zoom», §599): произведение по цепочке
    /// предков вместе со своим. `None` ≡ 1 — выведенный `Default`
    /// тождество, и страница без `zoom` не несёт ни множителя, ни ветки.
    /// Ставит стадия вычисленных значений; коробка, которую сделала
    /// раскладка, несёт зум своего родителя.
    pub zoom_eff: Option<f32>,
    /// Возможности шрифта (`font-feature-settings`, `font-variant`).
    pub font_features: Vec<(String, u32)>,
    /// Значение СВОЙСТВА `font-feature-settings` целиком (`normal` — пустой
    /// список). Отдельно от `font_features`: по css-fonts-4 §7.2 оно старше
    /// `font-variant-*` при ЛЮБОМ порядке объявлений и наследуется своим
    /// значением, а не пропадает, стоит ребёнку задать `font-variant`
    /// (`font-variant-04`).
    pub font_settings: Option<Vec<(String, u32)>>,
    /// `font-variation-settings` in the author's order; `normal` is empty.
    pub font_variations: Option<std::sync::Arc<[kamin_font_facts::font_facts::axes::AxisValue]>>,
    /// `font-optical-sizing`: false is `none`.
    pub font_optical_sizing: Option<bool>,
    /// Font-specific names stay unresolved until the used family is known
    /// (CSS Fonts 4 §font-variant-alternates-prop).
    pub font_alternates: Option<crate::style::computed::font_alternates::Alternates>,
    /// `font-synthesis-weight|style|small-caps: none` — подмена начертания
    /// запрещена (css-fonts-4 §6.5). Ложь = `none`, пусто = `auto`.
    pub font_synth: (Option<bool>, Option<bool>, Option<bool>),
    /// `font-kerning`: 0 `none`, 1 `normal`, 2 `auto`; inherits independently
    /// of font-variant and resolves before font-feature-settings.
    pub font_kerning: Option<u8>,
    /// `font-variant-emoji` (css-fonts-4 §6.13): 0 normal, 1 text, 2 emoji,
    /// 3 unicode; `None` — от родителя. Выбор представления эмодзи шрифтовой
    /// системой не управляется.
    pub font_variant_emoji: Option<u8>,
    /// `font-synthesis-position` (css-fonts-4 §font-synthesis-position):
    /// разрешён ли синтез надстрочных/подстрочных; `None` — от родителя.
    pub font_synth_position: Option<bool>,
}
