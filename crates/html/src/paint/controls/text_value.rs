//! The text an `<input>` displays for its value (HTML §4.10.5).

/// The display of a text control's value. In the Password state the user
/// agent obscures the value (HTML §4.10.5.1.6), which the rendering section
/// expresses as `-webkit-text-security: disc` in the UA sheet of every
/// engine (Blink and WebKit `html.css`, Gecko `forms.css`): each character
/// is painted as U+2022 BULLET. The displayed string is the only one built,
/// so the selection, the caret position and the measured width all follow
/// the obscured text and the value never reaches the frame. The placeholder
/// is not the value and stays readable.
pub(super) fn displayed(kind: &str, value: &str) -> String {
    if kind == "password" {
        value.chars().map(|_| '\u{2022}').collect()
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
    fn other_text_states_show_their_value() {
        for kind in ["text", "search", "email", "url", "tel", "number"] {
            assert_eq!(displayed(kind, "secret"), "secret", "{kind}");
        }
    }
}
