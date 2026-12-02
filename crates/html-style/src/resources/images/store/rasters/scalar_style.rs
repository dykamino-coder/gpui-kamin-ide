//! Conservative proof that inline declarations cannot observe local SVG ids.

use std::str::FromStr;
use svgtypes::{Color, Length, Paint};

/// Keep the style bytes in the key, but allow resource names elsewhere to
/// normalize when every declaration read by usvg is an id-independent value.
/// Use usvg's tokenizer: malformed trailing input is ignored by both parsers.
pub(super) fn independent(style: &str) -> bool {
    // Escapes and comments retain the exact key rather than adding a second
    // spelling/URL grammar to the cache. Unknown properties do the same.
    if style.contains(['\\', '/']) {
        return false;
    }
    let mut found = style.trim().is_empty();
    for decl in simplecss::DeclarationTokenizer::from(style) {
        let value = decl.value;
        let scalar = match decl.name {
            "color" => {
                matches!(value, "inherit" | "currentColor") || Color::from_str(value).is_ok()
            }
            "fill" | "stroke" => matches!(
                Paint::from_str(value),
                Ok(Paint::None | Paint::Inherit | Paint::CurrentColor | Paint::Color(_))
            ),
            "stroke-width" => value == "inherit" || Length::from_str(value).is_ok(),
            _ => false,
        };
        if !scalar {
            return false;
        }
        found = true;
    }
    found
}

#[cfg(test)]
mod tests {
    use super::independent;

    #[test]
    fn scalar_declarations_have_no_resource_edges() {
        for style in [
            "",
            " ",
            "color:rgba(1,2,3,1);fill:#397;stroke:none;stroke-width:2px",
            "fill:currentColor;fill:red!important;stroke:inherit;stroke-width:5%",
        ] {
            assert!(independent(style), "{style}");
        }
    }

    #[test]
    fn resource_edges_and_unproven_syntax_keep_exact_keys() {
        for style in [
            "fill:url(#x)",
            "fill:url('#x') red",
            "fill:context-fill",
            "stroke:context-stroke",
            "color:var(--x)",
            "stroke-width:calc(1px + 2px)",
            "filter:url(#x)",
            r"f\69 ll:red",
            "/* comment */fill:red",
            "not a declaration",
        ] {
            assert!(!independent(style), "{style}");
        }
    }
}
