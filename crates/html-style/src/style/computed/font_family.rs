//! Вычисленный стиль: разбор `font-family`. Выбирается первое ДОСТУПНОЕ
//! семейство списка по порядку, родовое наравне с названным (css-fonts-4
//! §first-available-font: установленное или подменённое `@font-face`, с U+0020
//! в unicode-range) — от него считаются метрики; при отсутствии всех — шрифт
//! документа (пустое имя). Весь
//! авторский список сохраняется (`font_families`) для подбора недостающих
//! глифов (CSS Fonts 4 §5.2). Имена проверяются и нормализуются по CSS2 §15.3.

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
    // Первое ДОСТУПНОЕ семейство списка — по порядку, родовое наравне с
    // названным (css-fonts-4 §5, Blink `CSSFontSelector::GetFontData`):
    // `serif, Ahem` набирается шрифтом за `serif`, а не `Ahem`. Обход —
    // `FontRegistrySnapshot::resolve_family_list`, единый для всех списков.
    //
    // Доступность даёт не только система: шрифт, принесённый страницей через
    // `@font-face`, тоже доступен, иначе `"WOFF Test", "WOFF Test CFF
    // Fallback"` при негодном `woff2` не доходил до второго имени. И мало
    // ИМЕТЬ шрифт: первым доступным семейство становится, только если его
    // unicode-range включает U+0020 (`first-available-font-002/007`,
    // `ex-unit-004`).
    //
    // Ничего не доступно — это шрифт ДОКУМЕНТА (CSS 2.1 §15.3), а не
    // неизвестное имя (`font-family-name-017/018/022`): метка — ПУСТОЕ имя.
    // `monospace` своего имени не даёт: лицо выбирается позже по языку
    // (`FontRegistrySnapshot::mono_family`), флаг `monospace` означает
    // ровно это и не угадывается по виду имени («Monotype Corsiva»).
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

/// Элемент разобранного списка: имя (нормализованное) или родовое слово.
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

/// Родовое слово — только БЕЗ кавычек (css-fonts-4 §4.1.1: names that happen
/// to be the same as a keyword value «must be quoted»): `"fantasy", serif` —
/// семейство «fantasy», затем родовое `serif` (`quoted-generic-ignored`).
/// Неквотированные `inherit`/`initial` семейством не бывают.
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

/// Весь список для подбора недостающих глифов (CSS Fonts 4 §5.2): родовое
/// слово — его лицо на платформе, родовое без лица выпадает.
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
