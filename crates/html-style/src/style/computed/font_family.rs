//! Вычисленный стиль: разбор `font-family`. Выбирается первое ДОСТУПНОЕ
//! семейство списка (css-fonts-4 §first-available-font: установленное или
//! подменённое `@font-face`, с U+0020 в unicode-range) — от него считаются метрики; при
//! его отсутствии подставляется родовое или шрифт документа (пустое имя). Весь
//! авторский список сохраняется (`font_families`) для подбора недостающих
//! глифов (CSS Fonts 4 §5.2). Имена проверяются и нормализуются по CSS2 §15.3.

use super::{Computed, family_name_ok, generic_family, is_generic, is_quote};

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
    let lower = v.to_ascii_lowercase();
    // Моноширинный запрос несёт смысл (код) и решает выбор
    // встроенного шрифта, если названного в системе нет.
    style.inh.font.monospace = Some(lower.contains("mono") || lower.contains("courier"));
    // Родовое имя — не пустое место: браузер подставляет за него
    // конкретный системный шрифт, и без подстановки разметка
    // набиралась умолчанием движка, шире браузерного. Берётся то
    // же семейство, что подставляет Chrome на этой системе.
    // Родовое имя — только БЕЗ кавычек (css-fonts-4 §4.1.1: names
    // that happen to be the same as a keyword value «must be quoted
    // to prevent confusion with the keywords»): `"fantasy", serif` —
    // семейство «fantasy», затем родовое `serif`
    // (`quoted-generic-ignored`).
    let quoted = |f: &str| f.starts_with('"') || f.starts_with('\'');
    enum ResolvedGeneric {
        Monospace,
        Family(&'static str),
    }
    let resolved_generic = v
        .split(',')
        .map(str::trim)
        .filter(|f| !quoted(f))
        .map(str::to_ascii_lowercase)
        .find_map(|f| {
            if f == "monospace" {
                Some(ResolvedGeneric::Monospace)
            } else {
                generic_family(&f).map(ResolvedGeneric::Family)
            }
        });
    // Первое НЕ родовое имя списка уходит в шрифт как есть:
    // подстановкой недостающего занимается сама система шрифтов.
    // Имя нормализуется до сравнения: неквотированное имя из
    // нескольких слов — это один пробел между ними (§15.3).
    // Имя в кавычках — СТРОКА, она берётся буквально: `"CSSTest   FamilyName"`
    // с тремя пробелами не совпадает с `CSSTest FamilyName` (css-fonts-4
    // §4.2 «spaces are not reduced», `font-family-name-007/008`).
    // Годно ли имя списка как ИМЯ СЕМЕЙСТВА: в кавычках — всегда
    // (даже `"serif"`), без кавычек — если это не родовое слово.
    let usable = |raw: &str| {
        let f = raw.trim_matches(is_quote);
        let lower = f.to_ascii_lowercase();
        !f.is_empty()
            && (quoted(raw)
                || (!is_generic(&lower) && !matches!(lower.as_str(), "inherit" | "initial")))
    };
    // Первое ДОСТУПНОЕ имя списка: браузер идёт по списку, пока
    // не найдёт шрифт (§15.3). Прежде бралось первое подходящее по
    // виду, и `font-family: Courier New, Ahem` при отсутствующем
    // `Courier New` набиралось подменой вместо `Ahem`.
    //
    // Доступность даёт не только система. Список установленных —
    // это снимок `all_font_names()`, снятый ОДИН РАЗ на старте
    // (`FontContext::install`), и шрифт, принесённый самой
    // страницей через `@font-face`, в него не попадает никогда.
    // Без учёта подмен список семейств не доходил до второго
    // имени: `font-family: "WOFF Test", "WOFF Test CFF Fallback"`
    // при НЕГОДНОМ `woff2` обязан взять второе имя, а вместо
    // этого отдавал системе первое, которого нет, — и весь набор
    // WOFF2 держался на случайном совпадении подмен.
    // Мало ИМЕТЬ шрифт: «первым доступным» (css-fonts-4
    // §first-available-font) семейство становится, только если в
    // его unicode-range включает U+0020 — от первого доступного считаются
    // метрики строки, `line-height: normal`, `ch` и `ex`.
    // Правило `@font-face` с `unicode-range` без пробела обязано
    // быть ПРОПУЩЕНО: `font-family: 'A-no-space', 'B'` меряется
    // по `B`, а не по первому имени списка. Прежде подмена от
    // такого правила проходила как доступная, и при замере по
    // настоящему имени доли кегля брались с ЧУЖОГО
    // файла — `first-available-font-002/007`, `ex-unit-004`.
    let registry = vcx.doc.font_snapshot();
    let named: Vec<_> = v
        .split(',')
        .map(str::trim)
        .filter(|raw| usable(raw))
        .map(family_name)
        .collect();
    if let Some(found) = registry.first_available_named(named.iter().map(String::as_str)) {
        let found_lower = found.to_ascii_lowercase();
        style.inh.font.monospace =
            Some(found_lower.contains("mono") || found_lower.contains("courier"));
        style.inh.font.font_family = Some(found.to_string());
        return;
    }
    // No name is available. The first generic name of the list stands in;
    // `monospace` gives no name of its own (its family comes later from
    // `FontRegistrySnapshot::mono_family` by the flag). Without a generic name it is
    // the DOCUMENT font (CSS 2.1 §15.3, "the user agent's default font"), not
    // an unknown name: DirectWrite replaced that with the system UI font
    // (`select_font`, Segoe UI), while the reference without `font-family` is
    // set in the document base (`font-family-name-017/018/022`, `standard-font-family`).
    // Метка «шрифт документа» — ПУСТОЕ имя: оно задано (родителя
    // не наследует, `-017`), а меряется и набирается как `None`.
    // Пока список установленных не снят (`fonts_known`), о
    // доступности судить нечем — ниже прежняя ветка.
    if registry.fonts_known() && lower.trim() != "inherit" {
        match resolved_generic {
            Some(ResolvedGeneric::Monospace) => {
                style.inh.font.monospace = Some(true);
                style.inh.font.font_family = None;
            }
            Some(ResolvedGeneric::Family(family)) => {
                style.inh.font.monospace = Some(false);
                style.inh.font.font_family = Some(family.to_string());
            }
            None => {
                style.inh.font.monospace = Some(false);
                style.inh.font.font_family = Some(String::new());
            }
        }
        return;
    }
    let first_named = v
        .split(',')
        .map(|f| f.trim().trim_matches(is_quote))
        .find(|f| {
            let lower = f.to_ascii_lowercase();
            !f.is_empty() && !is_generic(&lower) && !matches!(lower.as_str(), "inherit" | "initial")
        })
        // Неквотированное имя из нескольких слов НОРМАЛИЗУЕТСЯ:
        // последовательность пробельных знаков (включая переводы
        // строк) — это один пробел (`Courier   New` == `Courier
        // New`, CSS2 §15.3; font-family-013 и родня). Экранирование
        // раскрывается как в любом идентификаторе.
        .map(|f| {
            let un = crate::style::css::unescape(f);
            un.split_whitespace().collect::<Vec<_>>().join(" ")
        });
    if let Some(named) = first_named {
        style.inh.font.font_family = Some(named);
        return;
    }
    match resolved_generic {
        Some(ResolvedGeneric::Monospace) => {
            style.inh.font.monospace = Some(true);
            style.inh.font.font_family = None;
        }
        Some(ResolvedGeneric::Family(family)) => {
            style.inh.font.monospace = Some(false);
            style.inh.font.font_family = Some(family.to_string());
        }
        None => {
            style.inh.font.monospace = Some(false);
            style.inh.font.font_family = Some(String::new());
        }
    }
}

fn families(value: &str, vcx: crate::values::ValueCx<'_>) -> Vec<String> {
    value
        .split(',')
        .map(str::trim)
        .filter_map(|name| {
            if !name.starts_with(['\'', '"']) {
                let lower = name.to_ascii_lowercase();
                if lower == "monospace" {
                    return Some(vcx.doc.font_snapshot().mono_family(None).to_string());
                }
                if let Some(family) = generic_family(&lower) {
                    return Some(family.to_string());
                }
                if is_generic(&lower) {
                    return None;
                }
            }
            Some(family_name(name))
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
