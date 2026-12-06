//! Разбор шрифта: единицы шрифта в длинах, родовые семейства, font-feature-settings, имена
//! семейств, слово `stretch`.

/// Есть ли в записи длины в единицах шрифта (`em`, `rem`, `ex`, `ch`).
pub(in crate::style::computed) fn has_font_units(v: &str) -> bool {
    v.split(|c: char| !(c.is_ascii_alphanumeric() || c == '.' || c == '-'))
        .any(|t| {
            let unit = t.trim_start_matches(|c: char| c.is_ascii_digit() || c == '.' || c == '-');
            unit.len() < t.len()
                && matches!(
                    unit.to_ascii_lowercase().as_str(),
                    "em" | "rem" | "ex" | "ch"
                )
        })
}

/// Заменить длины в единицах шрифта на пиксели: `1em` → `16px`.
pub fn font_lengths_to_px(v: &str, em: f32, rem: f32, ex: f32, ch: f32) -> String {
    let mut out = String::with_capacity(v.len() + 8);
    let mut token = String::new();
    let flush = |token: &mut String, out: &mut String| {
        if token.is_empty() {
            return;
        }
        let unit_at = token
            .find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-'))
            .unwrap_or(token.len());
        let (num, unit) = token.split_at(unit_at);
        let k = match unit.to_ascii_lowercase().as_str() {
            "em" => Some(em),
            "rem" => Some(rem),
            "ex" => Some(ex),
            "ch" => Some(ch),
            _ => None,
        };
        match (k, num.parse::<f32>()) {
            (Some(k), Ok(n)) if unit_at > 0 => out.push_str(&format!("{}px", n * k)),
            _ => out.push_str(token),
        }
        token.clear();
    };
    for c in v.chars() {
        if c.is_ascii_alphanumeric() || c == '.' || c == '-' {
            token.push(c);
        } else {
            flush(&mut token, &mut out);
            out.push(c);
        }
    }
    flush(&mut token, &mut out);
    out
}

/// Семейство, которое подставляется за родовое имя.
///
/// A generic name is a class, not a font: the font system has no such family, and a
/// lookup by it finds nothing (and panics in a debug build). The same families
/// Chrome uses on this platform are substituted (the shared table
/// `kamin_font_facts::font_facts::generic`); otherwise the page is set in the
/// engine default and comes out wider than the reference.
///
/// `monospace` is not in the table: the `monospace` flag answers for it, and
/// its family is chosen later from those installed on the machine
/// (`FontRegistrySnapshot::mono_family`). Here it only does not count as a font name.
pub use {
    kamin_font_facts::font_facts::generic_family,
    kamin_font_facts::font_facts::is_generic_family as is_generic,
};

/// Список `font-feature-settings` (css-fonts-4 §7.1): `normal` — пустой,
/// иначе `<opentype-tag> [ <integer [0,∞]> | on | off ]?` через запятую.
/// Тег — СТРОКА ровно из четырёх печатных ASCII-знаков в ЛЮБЫХ кавычках:
/// `'liga' off` прежде терялся целиком (`trim_matches('"')` оставлял шесть
/// знаков — `font-feature-resolution-001/002`). Тот же разбор нужен
/// дескриптору в `@font-face`.
pub fn feature_list(v: &str) -> Option<Vec<(String, u32)>> {
    let v = v.trim();
    if v.eq_ignore_ascii_case("normal") {
        return Some(Vec::new());
    }
    let mut out = Vec::new();
    for token in v.split(',') {
        let token = token.trim();
        let q = token.chars().next()?;
        if q != '"' && q != '\'' {
            return None;
        }
        let rest = &token[1..];
        let end = rest.find(q)?;
        let tag = &rest[..end];
        if tag.len() != 4 || !tag.bytes().all(|b| (0x20..=0x7e).contains(&b)) {
            return None;
        }
        let on = match rest[end + 1..].trim() {
            "" | "on" => 1,
            "off" => 0,
            n => n.parse::<u32>().ok()?,
        };
        out.push((tag.to_string(), on));
    }
    Some(out)
}

/// Годное имя семейства: строка в кавычках либо ряд идентификаторов.
///
/// Идентификатор по §4.1.3 начинается с буквы, подчёркивания, не-ASCII знака
/// или экранирования; за ними идут буквы, цифры, дефисы, подчёркивания и
/// экранирования. Цифра первой запрещена, дефис с цифрой следом — тоже.
pub fn family_name_ok(part: &str) -> bool {
    if part.is_empty() {
        return false;
    }
    if (part.starts_with('"') && part.ends_with('"') && part.len() >= 2)
        || (part.starts_with('\'') && part.ends_with('\'') && part.len() >= 2)
    {
        return true;
    }
    part.split_whitespace().all(|word| {
        let mut chars = word.chars();
        let Some(first) = chars.next() else {
            return false;
        };
        let head_ok = first.is_alphabetic()
            || first == '_'
            || first == '\\'
            || first as u32 >= 0xa0
            || (first == '-'
                && word
                    .chars()
                    .nth(1)
                    .is_some_and(|c| c.is_alphabetic() || c == '_' || c as u32 >= 0xa0));
        head_ok
            && word.chars().all(|c| {
                c.is_alphanumeric() || c == '-' || c == '_' || c == '\\' || c as u32 >= 0xa0
            })
    })
}

/// `stretch` and its prefixed spellings (css-sizing-4 §4.1).
pub(in crate::style::computed) fn stretch_keyword(v: &str) -> bool {
    let v = v.trim();
    v.eq_ignore_ascii_case("stretch")
        || v.eq_ignore_ascii_case("-webkit-fill-available")
        || v.eq_ignore_ascii_case("-moz-available")
}
