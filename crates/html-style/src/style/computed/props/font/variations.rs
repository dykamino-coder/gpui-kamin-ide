//! Values of the properties of variable fonts (css-fonts-4 sections 7.1-7.2).

use crate::values::ValueCx;
use kamin_font_facts::font_facts::axes::AxisValue;

/// `font-variation-settings: normal | [ <opentype-tag> <number> ]#`.
pub fn variation_list(v: &str, vcx: ValueCx<'_>) -> Option<Vec<AxisValue>> {
    let mut rest = v.trim();
    let mut out = Vec::new();
    if rest.eq_ignore_ascii_case("normal") {
        return Some(out);
    }
    loop {
        let quote = rest.chars().next().filter(|c| matches!(c, '"' | '\''))?;
        let (tag, tail) = rest[1..].split_once(quote)?;
        let tag: [u8; 4] = tag.as_bytes().try_into().ok()?;
        if !tag.iter().all(|b| (0x20..=0x7e).contains(b)) {
            return None;
        }
        let end = crate::style::computed::top_level_comma(tail);
        let value = tail[..end.unwrap_or(tail.len())].trim();
        out.push((tag, crate::style::values::value::number(value, vcx)?));
        let Some(end) = end else {
            return Some(out);
        };
        rest = tail[end + 1..].trim_start();
    }
}

/// `font-optical-sizing: auto | none`.
pub fn optical_sizing(v: &str) -> Option<bool> {
    let v = v.trim();
    if v.eq_ignore_ascii_case("auto") {
        Some(true)
    } else {
        v.eq_ignore_ascii_case("none").then_some(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::style::computed::Computed;
    use crate::style::css::parse_decls;
    use crate::values::DocumentValues;

    #[test]
    fn a_setting_is_a_quoted_tag_and_a_number() {
        let doc = DocumentValues::detached(Default::default());
        let list = |v: &str| variation_list(v, doc.values());
        assert_eq!(list("normal"), Some(Vec::new()));
        assert_eq!(
            list("'wght' 650, \"XTRA\" calc(1 + min(2, 3))"),
            Some(vec![(*b"wght", 650.0), (*b"XTRA", 3.0)])
        );
        for wrong in [
            "",
            "wght 1",
            "'wght'",
            "'wgh' 1",
            "'wght' 1,",
            "'wght' 1px",
            "'wght' on",
        ] {
            assert_eq!(list(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn the_font_shorthand_resets_both_properties() {
        let doc = DocumentValues::detached(Default::default());
        let css = "font-variation-settings: 'wght' 650; font-optical-sizing: none";
        let apply = |css: &str| {
            let mut style = Computed::default();
            style.apply_decls_with_vars(&parse_decls(css), &Default::default(), doc.values());
            style.inh.font.clone()
        };
        let own = apply(css);
        assert_eq!(
            own.font_variations.as_deref(),
            Some(&[(*b"wght", 650.0)][..])
        );
        assert_eq!(own.font_optical_sizing, Some(false));
        let reset = apply(&format!("{css}; font: 20px Arial"));
        assert_eq!(reset.font_variations.as_deref(), Some(&[][..]));
        assert_eq!(reset.font_optical_sizing, Some(true));
    }
}
