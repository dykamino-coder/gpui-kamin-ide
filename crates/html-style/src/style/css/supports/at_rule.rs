//! `@supports at-rule(@name)` (CSS Conditional 5): один at-keyword, называющий
//! поддерживаемое at-правило в любом контексте. Перечень держится в согласии с
//! разборщиком таблицы, `@keyframes`, `@font-face` и `@font-feature-values`;
//! `@charset` — объявление кодировки, а не at-правило.

use super::*;

pub(super) fn supported(args: &str) -> bool {
    let Some(raw) = args.trim().strip_prefix('@') else {
        return false;
    };
    if !selector_tokens::ident(raw) {
        return false;
    }
    let name = unescape(raw).to_ascii_lowercase();
    top_level(&name)
        || matches!(
            name.as_str(),
            "stylistic" | "styleset" | "character-variant" | "swash" | "ornaments" | "annotation"
        )
        || MARGIN_BOXES.contains(&name.as_str())
}

/// The at-rules the parser reads in a style sheet's rule list, by their
/// ASCII-lowercase name without `@`; the descriptor blocks of
/// `@font-feature-values` and the margin boxes of `@page` are read only
/// inside their rules. Keep this registry aligned with sheet/rules, keyframes,
/// font-face and font-feature-values. `@charset` is an encoding
/// declaration, never an at-rule.
pub(in crate::style::css) fn top_level(name: &str) -> bool {
    matches!(
        name,
        "supports"
            | "media"
            | "layer"
            | "scope"
            | "namespace"
            | "import"
            | "page"
            | "font-face"
            | "keyframes"
            | "property"
            | "counter-style"
            | "position-try"
            | "font-feature-values"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn at_keyword_is_one_token_and_ascii_case_insensitive() {
        let doc = crate::values::DocumentValues::detached(crate::style::css::Media::default());
        let vcx = doc.values();
        for condition in [
            "at-rule(@supports)",
            "AT-RULE(@SuPpOrTs)",
            r"at-rule(@support\73)",
            r"at\2d rule(@supports)",
            "at-rule(@top-left)",
            "at-rule(@styleset)",
        ] {
            assert!(supports(condition, vcx), "{condition}");
        }
        for args in [
            "",
            "supports",
            "@",
            "@ supports",
            "@supports extra",
            "@supports, @media",
            "@supports()",
            "'@supports'",
            "@1supports",
            "@charset",
            "@container",
            "@unknown",
        ] {
            assert!(!supported(args), "{args}");
            assert!(supports(&format!("not at-rule({args})"), vcx), "{args}");
        }
    }
}
