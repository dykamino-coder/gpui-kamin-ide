//! Stored colour is the identity. Only the painted tone follows the theme.

use kamin_model::SESSION_COLORS;
use kamin_theme::chat::SWATCHES;

pub(super) fn menu_colors() -> impl Iterator<Item = &'static str> {
    SWATCHES.into_iter().map(|(index, _)| SESSION_COLORS[index])
}

pub fn resolve_session_color(hex: &str) -> &str {
    tone(hex, kamin_theme::current_is_light())
}

pub(crate) fn tone(hex: &str, light: bool) -> &str {
    if light {
        for (index, variant) in SWATCHES {
            if SESSION_COLORS[index].eq_ignore_ascii_case(hex) {
                return variant;
            }
        }
    }
    hex
}

#[cfg(test)]
mod tests {
    use super::*;
    use kamin_theme::{Color, DARK, LIGHT, chat::check_ink, palette::contrast};

    #[test]
    fn every_stored_colour_has_one_swatch_and_a_readable_check() {
        let mut colors: Vec<_> = menu_colors().collect();
        assert_eq!(colors.len(), SESSION_COLORS.len());
        assert_eq!(colors[3], SESSION_COLORS[6]);
        colors.sort_unstable();
        let mut all = SESSION_COLORS;
        all.sort_unstable();
        assert_eq!(colors, all);
        for stored in colors {
            assert_eq!(tone(stored, false), stored);
            assert_ne!(tone(stored, true), stored);
            for (light, p) in [(false, DARK), (true, LIGHT)] {
                let hex = tone(stored, light);
                assert_eq!(tone(&stored.to_uppercase(), light).to_lowercase(), hex);
                let fill = Color::hex(u32::from_str_radix(&hex[1..], 16).unwrap());
                for theme in [
                    p,
                    kamin_theme::Palette {
                        pill: fill,
                        pill_ink: fill,
                        ..p
                    },
                ] {
                    assert!(contrast(check_ink(&theme, fill), fill) >= 3.0, "{hex}");
                }
            }
        }
        assert_eq!(tone("#123456", true), "#123456");
    }
}
