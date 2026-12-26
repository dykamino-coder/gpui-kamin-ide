//! Загрузка шрифтов страницы: по правилам `@font-face` читает файлы, отдаёт их системе и
//! заполняет таблицы семейства документа — подмену имени, лица с дескрипторами, возможности,
//! `size-adjust` по наклону, покрытие пробела `unicode-range` (css-fonts-4 §first-available-font)
//! и базовую линию `romn`. Полная загрузка сбрасывает таблицы документа, дозагрузка
//! (`<iframe>`) — нет.

use super::sfnt_axes::or_axis;
use super::{declaration, faces, is_quote, read_font, sfnt_romn_baseline, source, stretch_desc};
use crate::budget::admission::{Admission, Error};
use crate::values::ValueCx;

/// Покрытие U+0020 объединёнными unicode-range семейства, без проверки глифа.
/// Имена без зарегистрированного дескриптора покрывают весь набор знаков.
#[cfg(feature = "engine-test-support")]
#[test_pub]
pub(crate) fn covers_space(family: &str, vcx: ValueCx<'_>) -> bool {
    vcx.doc.font_snapshot().covers_space(family)
}

/// Whether a `unicode-range` descriptor holds U+0020 (`coverage::ranges`).
pub(super) fn range_has_space(value: Option<&str>) -> bool {
    let ranges = crate::font_facts::coverage::ranges(value);
    crate::font_facts::coverage::covers(&ranges, 0x20)
}

/// Разобрать правила `@font-face` из таблицы стилей и загрузить шрифты.
#[cfg(any(test, feature = "engine-test-support"))]
#[test_pub]
pub(crate) fn load_faces(
    css: &str,
    fonts: &crate::text::text_fonts::TextFonts,
    vcx: ValueCx<'_>,
) -> Result<(), crate::dom::outcome::DocumentFailure> {
    let admission = admit(css, vcx)?;
    clear(fonts, vcx);
    Ok(load_faces_into(css, None, fonts, vcx, &admission, None)?)
}

fn clear(fonts: &crate::text::text_fonts::TextFonts, vcx: ValueCx<'_>) {
    // Имена семейств придумывает страница, и на соседней странице то же имя
    // значит другой файл — поэтому таблица подмены живёт РОВНО одну страницу.
    vcx.doc.font_faces.aliases.borrow_mut().clear();
    vcx.doc.font_faces.features.borrow_mut().clear();
    vcx.doc.font_faces.faces.borrow_mut().clear();
    vcx.doc.font_faces.has_space.borrow_mut().clear();
    vcx.doc.font_faces.size_adjust.borrow_mut().clear();
    super::metric_overrides::clear(vcx);
    vcx.doc.font_faces.romn.borrow_mut().clear();
    super::math::clear_aliases(fonts);
}

pub fn load_faces_sheets(
    sheets: &[impl AsRef<str>],
    base: Option<&url::Url>,
    fonts: &crate::text::text_fonts::TextFonts,
    vcx: ValueCx<'_>,
    used: &super::used_chars::UsedChars,
) -> Result<(), Error> {
    clear(fonts, vcx);
    let admission = vcx
        .doc
        .budget
        .borrow()
        .clone()
        .map(Admission::new)
        .unwrap_or_default();
    for css in sheets {
        load_faces_into(css.as_ref(), base, fonts, vcx, &admission, Some(used))?;
    }
    Ok(())
}

#[cfg(any(test, feature = "engine-test-support"))]
fn admit(css: &str, vcx: ValueCx<'_>) -> Result<Admission, Error> {
    let revision = vcx.doc.budget.borrow().clone();
    if let Some(revision) = revision {
        let admission = Admission::new(revision);
        crate::css_syntax::admission::admit(css, &admission)?;
        Ok(admission)
    } else {
        crate::css_syntax::admission::standalone(css)
    }
}

pub(super) fn load_faces_into(
    css: &str,
    base: Option<&url::Url>,
    fonts: &crate::text::text_fonts::TextFonts,
    vcx: ValueCx<'_>,
    admission: &Admission,
    used: Option<&super::used_chars::UsedChars>,
) -> Result<(), Error> {
    for block in faces(css, vcx) {
        let (Some(family), Some(src)) = (declaration(&block, "font-family"), source(&block)) else {
            continue;
        };
        // A subset no character of the document falls in is not loaded
        // (css-fonts-4 section 4.5); it is not available either.
        let ranges =
            crate::font_facts::coverage::ranges(declaration(&block, "unicode-range").as_deref());
        if used.is_some_and(|used| !used.intersects(&ranges)) {
            continue;
        }
        let src = crate::resources::url_loader::resolve(&src, base, admission)?;
        let real = vcx.doc.font_faces.loaded.borrow().get(&src).cloned();
        let real = match real {
            Some(hit) => hit,
            None => {
                let loaded = read_font(&src, vcx.doc).and_then(|bytes| {
                    super::math::remember(&src, &bytes, fonts);
                    let axes = super::sfnt_axes::read(&bytes);
                    if !axes.is_empty() {
                        let mut by_src = vcx.doc.font_faces.axes_by_src.borrow_mut();
                        by_src.insert(src.clone(), axes);
                    }
                    let romn = sfnt_romn_baseline(&bytes);
                    vcx.doc
                        .font_faces
                        .romn_by_src
                        .borrow_mut()
                        .insert(src.clone(), romn);
                    crate::text::metrics::load_font(bytes, fonts)
                });
                vcx.doc
                    .font_faces
                    .loaded
                    .borrow_mut()
                    .insert(src.clone(), loaded.clone());
                loaded
            }
        };
        if let Some(real) = real {
            super::math::register(&src, &real, fonts);
            let name = family.trim_matches(is_quote).to_ascii_lowercase();
            if let Some(Some(v)) = vcx.doc.font_faces.romn_by_src.borrow().get(&src).copied() {
                vcx.doc.font_faces.romn.borrow_mut().insert(name.clone(), v);
            }
            // Правил на одно семейство бывает много: пробел у семейства есть,
            // если его несёт хоть одно из них.
            let space = range_has_space(declaration(&block, "unicode-range").as_deref());
            {
                let mut s = vcx.doc.font_faces.has_space.borrow_mut();
                let seen = s.entry(name.clone()).or_insert(false);
                *seen |= space;
            };
            // Лицо запоминается вместе с шириной из дескриптора: выбор между
            // правилами одного семейства ведёт §font-matching.
            // `size-adjust: <percentage [0,∞]>`; без дескриптора — 100%.
            let adjust = declaration(&block, "size-adjust")
                .and_then(|v| v.trim().strip_suffix('%')?.trim().parse::<f32>().ok())
                .filter(|p| *p >= 0.0)
                .map_or(1.0, |p| p / 100.0);
            // Наклон лица — дескриптор `font-style` (css-fonts-4
            // §font-prop-desc): `italic`, `oblique [<angle>{1,2}]`, иначе normal.
            let slope =
                match declaration(&block, "font-style").map(|v| v.trim().to_ascii_lowercase()) {
                    Some(v) if v.starts_with("italic") => 1u8,
                    Some(v) if v.starts_with("oblique") => 2,
                    _ => 0,
                };
            vcx.doc
                .font_faces
                .size_adjust
                .borrow_mut()
                .entry(name.clone())
                .or_default()
                .push((slope, adjust));
            super::metric_overrides::register(&name, slope, &block, vcx);
            let by_src = vcx.doc.font_faces.axes_by_src.borrow();
            let axes = by_src.get(&src).cloned().unwrap_or_default();
            drop(by_src);
            let declared = declaration(&block, "font-stretch");
            let width = stretch_desc(declared.as_deref());
            let width = or_axis(declared.as_deref(), width, &axes, b"wdth");
            let declared = declaration(&block, "font-weight");
            let weight = super::matching::range(declared.as_deref(), 400.0);
            let weight = or_axis(declared.as_deref(), weight, &axes, b"wght");
            let declared = declaration(&block, "font-style");
            let (slope, angle) = super::matching::slope(declared.as_deref());
            let slants =
                crate::font_facts::axes::axis(&axes, *b"slnt").is_some_and(|a| a.min < 0.0);
            let features = declaration(&block, "font-feature-settings")
                .and_then(|v| crate::style::computed::feature_list(&v))
                .unwrap_or_default();
            vcx.doc
                .font_faces
                .faces
                .borrow_mut()
                .entry(name.clone())
                .or_default()
                .push(super::matching::Face {
                    width,
                    weight,
                    slope,
                    angle,
                    family: real.clone(),
                    adjust,
                    features,
                    ranges,
                    auto_slant: slants && declared.is_none(),
                    axes,
                });
            if let Some(list) = declaration(&block, "font-feature-settings")
                .and_then(|v| crate::style::computed::feature_list(&v))
            {
                vcx.doc
                    .font_faces
                    .features
                    .borrow_mut()
                    .insert(name.clone(), list);
            }
            vcx.doc.font_faces.aliases.borrow_mut().insert(name, real);
        }
    }
    vcx.doc.font_registry_changed();
    Ok(())
}

/// Множитель `size-adjust` лица, которое подбор по наклону (css-fonts-4
/// §font-style-matching; Blink `font_face_cache.cc`) выберет для
/// запроса `want`: 0 normal, 1 italic, 2 oblique. Порядок наклонов лиц:
/// italic → italic, oblique, normal; normal → normal, oblique, italic
/// (§5.2 шаг 2); oblique → oblique, normal, italic — наклонный запрос на
/// курсивное лицо не падает (csswg#9389, `italic-oblique-fallback`). Среди
/// лиц одного наклона вес и ширину мы не выбираем: расходятся их множители —
/// 1.0 (`oblique-last-resort-weight-selection`: два oblique-лица, 100% и 50%).
#[cfg(feature = "engine-test-support")]
#[test_pub]
pub(crate) fn size_adjust(family: &str, want: u8, vcx: ValueCx<'_>) -> f32 {
    vcx.doc.font_snapshot().size_adjust(family, want)
}
