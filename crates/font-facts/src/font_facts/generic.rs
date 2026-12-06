//! Платформенная таблица обобщённых семейств CSS Fonts 4 (§4.2) — единый источник истины
//! для разбора, каскада и подбора шрифтов.

/// The family behind the generic `sans-serif` on this platform.
#[cfg(target_os = "windows")]
pub const GENERIC_SANS: &str = "Arial";

/// The family behind the generic `sans-serif` on this platform.
#[cfg(target_os = "macos")]
pub const GENERIC_SANS: &str = "Helvetica";

/// The family behind the generic `sans-serif` on this platform.
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub const GENERIC_SANS: &str = "Noto Sans";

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

/// The platform's generic family table (css-fonts-4 §4.2).
///
/// On Windows this matches Chrome: default font settings name Times New Roman,
/// Arial, Comic Sans MS and Impact; `system-ui` is the system message font
/// (Segoe UI); `math` is Cambria Math and `emoji` is Segoe UI Emoji.
/// `monospace` is resolved later by language (`mono_family`). `ui-serif`,
/// `ui-sans-serif`, `ui-monospace`, `ui-rounded` and `fangsong` have no
/// guaranteed face on Windows: they match nothing so the family list walk
/// continues to the next family instead of falling back to Segoe UI.
pub fn generic_family(lower: &str) -> Option<&'static str> {
    #[cfg(target_os = "windows")]
    {
        match lower {
            "sans-serif" => Some(GENERIC_SANS),
            "system-ui" => Some("Segoe UI"),
            "serif" => Some("Times New Roman"),
            "cursive" => Some("Comic Sans MS"),
            "fantasy" => Some("Impact"),
            "math" => Some("Cambria Math"),
            "emoji" => Some("Segoe UI Emoji"),
            _ => None,
        }
    }
    #[cfg(target_os = "macos")]
    {
        match lower {
            "sans-serif" => Some(GENERIC_SANS),
            "system-ui" => Some(".SystemUIFont"),
            "serif" => Some("Times"),
            "cursive" => Some("Apple Chancery"),
            "fantasy" => Some("Papyrus"),
            "math" => Some("STIX Two Math"),
            "emoji" => Some("Apple Color Emoji"),
            _ => None,
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        match lower {
            "sans-serif" => Some(GENERIC_SANS),
            "system-ui" => Some(GENERIC_SANS),
            "serif" => Some("Noto Serif"),
            "cursive" => Some("Comic Sans MS"),
            "fantasy" => Some("Impact"),
            "math" => Some("Noto Sans Math"),
            "emoji" => Some("Noto Color Emoji"),
            _ => None,
        }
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
        for unmapped in [
            "monospace",
            "ui-serif",
            "ui-sans-serif",
            "ui-monospace",
            "ui-rounded",
            "fangsong",
        ] {
            assert_eq!(generic_family(unmapped), None, "{unmapped}");
        }
    }
}
