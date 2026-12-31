//! Resolve action colours together. A partially specified theme must never
//! inherit the foreground or hover hue of a different accent.

use super::color_math::mixc;
use crate::theme_sync::{BLACK, WHITE};
use kamin_theme::{Color, Palette, palette::contrast};

pub(super) fn apply(p: &mut Palette, fill: Color, hover: Option<Color>, ink: Option<Color>) {
    let readable = |fg, bg| contrast(fg, bg) >= 4.5;
    let foreground = ink
        .into_iter()
        .chain([p.bg_base, p.text_primary, BLACK, WHITE])
        .find(|&c| readable(c, fill) && hover.is_none_or(|h| readable(c, h)))
        .or_else(|| ink.filter(|&c| readable(c, fill)))
        .unwrap_or_else(|| if readable(BLACK, fill) { BLACK } else { WHITE });
    // Prefer the theme's own ink for the highlight. At the contrast boundary
    // move away from the foreground instead, including for very pale accents.
    let over = hover
        .filter(|&c| readable(foreground, c))
        .unwrap_or_else(|| {
            [p.text_primary, p.bg_base, WHITE, BLACK]
                .into_iter()
                .map(|c| mixc(fill, c, 0.18))
                .find(|&c| !super::color_math::close(c, fill) && readable(foreground, c))
                .unwrap_or(fill)
        });
    p.accent_action = fill;
    p.accent_action_hover = over;
    p.accent_action_fg = foreground;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme::resolve::resolve_palette;
    use serde_json::json;

    #[test]
    fn partial_actions_follow_their_ground_in_both_modes() {
        for (dark, base) in [(true, kamin_theme::DARK), (false, kamin_theme::LIGHT)] {
            for value in ["#ff9020", "#112244", "#777", "#fff", "#000"] {
                let p = resolve_palette(&json!({"button.background":value}), dark, base);
                assert_eq!(p.accent_primary, p.accent_action);
                assert_ne!(p.accent_action_hover, base.accent_action_hover);
                assert_ne!(p.accent_action_hover, p.accent_action);
                for ground in [p.accent_action, p.accent_action_hover] {
                    assert!(contrast(p.accent_action_fg, ground) >= 4.5);
                }
            }
        }
    }

    #[test]
    fn dedicated_button_keys_win_over_general_accent() {
        let p = resolve_palette(
            &json!({
                "focusBorder":"#00f", "button.background":"#f90",
                "button.hoverBackground":"#fb0", "button.foreground":"#111"
            }),
            true,
            kamin_theme::DARK,
        );
        assert_eq!(p.accent_action, Color::hex(0xff9900));
        assert_eq!(p.accent_action_hover, Color::hex(0xffbb00));
        assert_eq!(p.accent_action_fg, Color::hex(0x111111));
    }
}
