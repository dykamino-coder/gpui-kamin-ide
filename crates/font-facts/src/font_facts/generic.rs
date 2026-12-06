//! Per-platform table of CSS Fonts 4 generic families (§4.2), the single source of
//! truth for parsing, the cascade, measuring and painting: which face stands behind a
//! generic keyword and which face sets the empty family name (the document font).
//!
//! The table is one slice per platform (`platform::TABLE`). A generic without an
//! entry "does not match any font" (css-fonts-4 §4.2): the family-list walk
//! (`family_list`) goes on to the next entry. `monospace` never has an entry: its
//! face is chosen later by language (`FontRegistrySnapshot::mono_family`). A
//! per-language table (css-fonts-4 §4.2 "may vary by language") would be a second
//! key of the same lookup, not a new mechanism.

/// The family behind the generic `sans-serif` on this platform.
pub const GENERIC_SANS: &str = platform::SANS;

/// Chrome on Windows: default font settings name Times New Roman, Arial,
/// Comic Sans MS and Impact; `system-ui` is the system message font (Segoe UI,
/// `NONCLIENTMETRICS`); `math` is Cambria Math, `emoji` Segoe UI Emoji.
#[cfg(target_os = "windows")]
mod platform {
    pub const SANS: &str = "Arial";
    pub const TABLE: &[(&str, &str)] = &[
        ("sans-serif", SANS),
        ("serif", "Times New Roman"),
        ("system-ui", "Segoe UI"),
        ("cursive", "Comic Sans MS"),
        ("fantasy", "Impact"),
        ("math", "Cambria Math"),
        ("emoji", "Segoe UI Emoji"),
    ];
}

/// Chrome on macOS: default settings Times, Helvetica, Apple Chancery and
/// Papyrus. `system-ui` is the CoreText UI font, which has no enumerable family
/// name; the text system resolves the name `.SystemUIFont` to it itself
/// (`gpui::text_system` font name mapping), see [`text_system_resolves`].
#[cfg(target_os = "macos")]
mod platform {
    pub const SANS: &str = "Helvetica";
    pub const TABLE: &[(&str, &str)] = &[
        ("sans-serif", SANS),
        ("serif", "Times"),
        ("system-ui", super::SYSTEM_UI_NAME),
        ("cursive", "Apple Chancery"),
        ("fantasy", "Papyrus"),
        ("math", "STIX Two Math"),
        ("emoji", "Apple Color Emoji"),
    ];
}

/// Linux and other fontconfig systems: Noto is the base face set of current
/// distributions. `cursive` and `fantasy` have no entry: fontconfig's
/// `60-latin.conf` lists only optional commercial faces for them and none ships
/// with a base system, so they honestly match nothing and the walk goes on.
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod platform {
    pub const SANS: &str = "Noto Sans";
    pub const TABLE: &[(&str, &str)] = &[
        ("sans-serif", SANS),
        ("serif", "Noto Serif"),
        ("system-ui", SANS),
        ("math", "Noto Sans Math"),
        ("emoji", "Noto Color Emoji"),
    ];
}

/// The name under which the text system itself finds the platform UI font.
#[cfg(target_os = "macos")]
const SYSTEM_UI_NAME: &str = ".SystemUIFont";

/// Whether `lower` (already ASCII-lowercased) is a CSS Fonts 4 generic family
/// keyword (`<generic-family>`, css-fonts-4 §4.2).
pub fn is_generic_family(lower: &str) -> bool {
    matches!(
        lower,
        "serif"
            | "sans-serif"
            | "monospace"
            | "cursive"
            | "fantasy"
            | "system-ui"
            | "ui-serif"
            | "ui-sans-serif"
            | "ui-monospace"
            | "ui-rounded"
            | "emoji"
            | "math"
            | "fangsong"
    )
}

/// The platform face behind the generic `lower`; `None` when the platform has
/// none (the generic matches nothing) and for `monospace` (chosen by language).
pub fn generic_family(lower: &str) -> Option<&'static str> {
    platform::TABLE
        .iter()
        .find(|(generic, _)| *generic == lower)
        .map(|&(_, family)| family)
}

/// Every generic with a platform face, in table order.
pub fn generic_table() -> &'static [(&'static str, &'static str)] {
    platform::TABLE
}

/// A family name the text system resolves by itself, so it is available even
/// though no installed font carries it (macOS `.SystemUIFont`).
pub fn text_system_resolves(family: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        family == SYSTEM_UI_NAME
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = family;
        false
    }
}

/// The face an EMPTY family name is measured and drawn with. The empty name is
/// the document font (CSS 2.1 §15.3 "the user agent's default font"): the
/// document's base family, and while that is unset the platform `sans-serif`.
/// A non-empty name is returned as is. This is the only place that decides it.
pub fn or_document_family<'a>(family: &'a str, document_family: &'a str) -> &'a str {
    if !family.is_empty() {
        family
    } else if !document_family.is_empty() {
        document_family
    } else {
        GENERIC_SANS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_css_generic_keywords_are_recognized() {
        for kw in [
            "serif",
            "sans-serif",
            "monospace",
            "cursive",
            "fantasy",
            "system-ui",
            "ui-serif",
            "ui-sans-serif",
            "ui-monospace",
            "ui-rounded",
            "emoji",
            "math",
            "fangsong",
        ] {
            assert!(is_generic_family(kw), "{kw} must be a generic family");
        }
        assert!(!is_generic_family("arial"));
        assert!(!is_generic_family("segoe ui"));
    }

    #[test]
    fn table_holds_only_generics_and_never_monospace_or_ui_generics() {
        for &(generic, family) in generic_table() {
            assert!(is_generic_family(generic), "{generic}");
            assert!(!family.is_empty(), "{generic}");
            assert_eq!(generic_family(generic), Some(family));
        }
        assert_eq!(generic_family("sans-serif"), Some(GENERIC_SANS));
        assert!(generic_family("system-ui").is_some());
        for unmapped in [
            "monospace",
            "ui-serif",
            "ui-sans-serif",
            "ui-monospace",
            "ui-rounded",
            "fangsong",
            "arial",
        ] {
            assert_eq!(generic_family(unmapped), None, "{unmapped}");
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_generic_table_matches_chrome() {
        assert_eq!(generic_family("sans-serif"), Some("Arial"));
        assert_eq!(generic_family("serif"), Some("Times New Roman"));
        assert_eq!(generic_family("cursive"), Some("Comic Sans MS"));
        assert_eq!(generic_family("fantasy"), Some("Impact"));
        assert_eq!(generic_family("system-ui"), Some("Segoe UI"));
        assert_eq!(generic_family("math"), Some("Cambria Math"));
        assert_eq!(generic_family("emoji"), Some("Segoe UI Emoji"));
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    #[test]
    fn fontconfig_cursive_and_fantasy_claim_no_windows_face() {
        assert_eq!(generic_family("cursive"), None);
        assert_eq!(generic_family("fantasy"), None);
    }

    #[test]
    fn empty_name_is_the_document_family_then_platform_sans() {
        assert_eq!(or_document_family("Ahem", "Times New Roman"), "Ahem");
        assert_eq!(or_document_family("", "Times New Roman"), "Times New Roman");
        assert_eq!(or_document_family("", ""), GENERIC_SANS);
    }

    #[test]
    fn system_ui_is_available_through_the_text_system_only_where_it_must_be() {
        let system_ui = generic_family("system-ui").unwrap();
        assert_eq!(
            text_system_resolves(system_ui),
            cfg!(target_os = "macos"),
            "{system_ui}"
        );
        assert!(!text_system_resolves("Arial"));
    }
}
