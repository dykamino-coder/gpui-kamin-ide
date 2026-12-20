//! The text an `<input>` displays for its value (HTML §4.10.5).

/// The display of a text control's value. In the Password state the user
/// agent obscures the value (HTML §4.10.5.1.6), which the rendering section
/// expresses as `-webkit-text-security: disc` in the UA sheet of every
/// engine (Blink and WebKit `html.css`, Gecko `forms.css`): each extended
/// grapheme cluster (UAX #29), the unit a user types and deletes, is painted
/// as one U+2022 BULLET (Blink `LayoutText` masks per
/// `LengthOfGraphemeCluster`). The displayed string is the only one built,
/// so the selection, the caret position and the measured width all follow
/// the obscured text and the value never reaches the frame. The placeholder
/// is not the value and stays readable.
pub(super) fn displayed(kind: &str, value: &str) -> String {
    if kind == "password" {
        use unicode_segmentation::UnicodeSegmentation;
        value.graphemes(true).map(|_| '\u{2022}').collect()
    } else {
        value.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::displayed;

    #[test]
    fn password_value_is_one_bullet_per_character() {
        assert_eq!(displayed("password", "s3cr\u{e9}t"), "\u{2022}".repeat(6));
        assert_eq!(displayed("password", ""), "");
    }

    #[test]
    fn password_value_is_one_bullet_per_grapheme_cluster() {
        // Blink `layout_text.cc` masks per `LengthOfGraphemeCluster`: a base
        // with a combining mark and a joined emoji sequence are one each.
        assert_eq!(displayed("password", "e\u{301}"), "\u{2022}");
        assert_eq!(
            displayed("password", "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}x"),
            "\u{2022}".repeat(2)
        );
        assert_eq!(displayed("password", "a\r\nb"), "\u{2022}".repeat(3));
    }

    #[test]
    fn other_text_states_show_their_value() {
        for kind in ["text", "search", "email", "url", "tel", "number"] {
            assert_eq!(displayed(kind, "secret"), "secret", "{kind}");
        }
    }
}
