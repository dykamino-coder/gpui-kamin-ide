//! Computed style: `font-family` parsing. The first AVAILABLE family of the list is
//! chosen in order, generic and named alike (css-fonts-4 §first-available-font:
//! installed or supplied by `@font-face`, with U+0020 in its unicode-range); metrics
//! come from it, and when none is available, from the document font (the empty
//! name). The whole author list is kept (`font_families`) for missing-glyph
//! fallback (CSS Fonts 4 §5.2). Names are validated and normalised per CSS2 §15.3.

use super::{Computed, family_name_ok, generic_family, is_generic, is_quote};
use kamin_font_facts::font_facts::{FamilyEntry, ResolvedFamily};

pub(super) fn apply(style: &mut Computed, v: &str, vcx: crate::values::ValueCx<'_>) {
    if v.eq_ignore_ascii_case("inherit") {
        style.inh.font.font_family = None;
        style.inh.font.font_families = None;
        style.inh.font.monospace = None;
        return;
    }
    // Имя семейства — либо строка в кавычках, либо ряд
    // ИДЕНТИФИКАТОРОВ (§15.3). Неверное имя делает объявление
    // недействительным целиком (§4.2): прежде разбор просто
    // пропускал негодное имя и брал следующее из списка, из-за
    // чего `font-family: 1Ahem, Ahem` набиралось шрифтом Ahem.
    if !v.split(',').all(|part| family_name_ok(part.trim())) {
        return;
    }
    style.inh.font.font_families = accept_parsed!(style, Some(families(v, vcx)));
    let entries: Vec<Entry> = v.split(',').filter_map(entry).collect();
    // The first AVAILABLE family of the list, in order, generic and named alike
    // (css-fonts-4 §5, Blink `CSSFontSelector::GetFontData`): `serif, Ahem` is
    // set in the `serif` face, not in Ahem. The walk is
    // `FontRegistrySnapshot::resolve_family_list`, shared by every list.
    //
    // Availability is not only the system's: a font brought by the page through
    // `@font-face` is available too, otherwise `"WOFF Test", "WOFF Test CFF
    // Fallback"` with a broken `woff2` never reached the second name. Having the
    // font is not enough either: a family is the first available only when its
    // unicode-range includes U+0020 (`first-available-font-002/007`,
    // `ex-unit-004`).
    //
    // Nothing available means the DOCUMENT font (CSS 2.1 §15.3), not an unknown
    // name (`font-family-name-017/018/022`): the marker is the EMPTY name.
    // `monospace` gives no name of its own: its face is chosen later by language
    // (`FontRegistrySnapshot::mono_family`); the `monospace` flag means exactly
    // that and is not guessed from how a name looks ("Monotype Corsiva").
    let registry = vcx.doc.font_snapshot();
    let resolved = registry.resolve_family_list(entries.iter().map(Entry::as_list_entry));
    let (family, monospace) = match resolved {
        ResolvedFamily::Named(name) => (Some(name.to_string()), false),
        ResolvedFamily::Generic(face) => (Some(face.to_string()), false),
        ResolvedFamily::Monospace => (None, true),
        ResolvedFamily::Document => (Some(String::new()), false),
    };
    style.inh.font.font_family = family;
    style.inh.font.monospace = Some(monospace);
}

/// An entry of the parsed list: a (normalised) name or a generic keyword.
enum Entry {
    Named(String),
    Generic(String),
}

impl Entry {
    fn as_list_entry(&self) -> FamilyEntry<'_> {
        match self {
            Entry::Named(name) => FamilyEntry::Named(name),
            Entry::Generic(generic) => FamilyEntry::Generic(generic),
        }
    }
}

/// A generic keyword is only ever UNQUOTED (css-fonts-4 §4.1.1: names that happen
/// to be the same as a keyword value "must be quoted"): `"fantasy", serif` is the
/// family "fantasy", then the generic `serif` (`quoted-generic-ignored`).
/// Unquoted `inherit`/`initial` are never a family.
fn entry(raw: &str) -> Option<Entry> {
    let raw = raw.trim();
    if raw.trim_matches(is_quote).is_empty() {
        return None;
    }
    if !raw.starts_with(['\'', '"']) {
        let lower = raw.to_ascii_lowercase();
        if is_generic(&lower) {
            return Some(Entry::Generic(lower));
        }
        if matches!(lower.as_str(), "inherit" | "initial") {
            return None;
        }
    }
    Some(Entry::Named(family_name(raw)))
}

/// The whole list for missing-glyph fallback (CSS Fonts 4 §5.2): a generic keyword
/// becomes its platform face; a generic without a face is dropped.
fn families(value: &str, vcx: crate::values::ValueCx<'_>) -> Vec<String> {
    value
        .split(',')
        .filter_map(entry)
        .filter_map(|entry| match entry {
            Entry::Generic(generic) if generic == "monospace" => {
                Some(vcx.doc.font_snapshot().mono_family(None).to_string())
            }
            Entry::Generic(generic) => generic_family(&generic).map(str::to_string),
            Entry::Named(name) => Some(name),
        })
        .collect()
}

/// Имя семейства из элемента списка: строка в кавычках — буквально (только
/// экранирование), ряд идентификаторов — через один пробел (CSS2 §15.3).
fn family_name(raw: &str) -> String {
    let un = crate::style::css::unescape(raw.trim_matches(is_quote));
    if raw.starts_with(['\'', '"']) {
        return un;
    }
    un.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The variable axes the style names, `own` over `parent`.
pub fn inherit_axes(target: &mut Computed, own: &Computed, parent: &Computed) {
    let (own, up) = (&own.inh.font, &parent.inh.font);
    let variations = own.font_variations.as_ref();
    target.inh.font.font_variations = variations.or(up.font_variations.as_ref()).cloned();
    target.inh.font.font_optical_sizing = own.font_optical_sizing.or(up.font_optical_sizing);
}

pub fn inherit(target: &mut Computed, own: &Computed, parent: &Computed) {
    target.inh.font.font_family = own
        .inh
        .font
        .font_family
        .clone()
        .or_else(|| parent.inh.font.font_family.clone());
    target.inh.font.font_families = own
        .inh
        .font
        .font_families
        .clone()
        .or_else(|| parent.inh.font.font_families.clone());
}
