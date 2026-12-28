//! The two built-in palettes. A theme of an extension replaces the colours of
//! the panels over one of them (`theme::resolve` of the shell).

use crate::color::Color;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Palette {
    // Фоны (elevation ramp)
    pub bg_primary: Color,
    pub bg_base: Color,
    pub bg_mantle: Color,
    pub bg_sidebar: Color,
    pub bg_surface: Color,
    pub bg_overlay: Color,
    // Редактор
    pub editor_bg: Color,
    pub editor_fg: Color,
    pub editor_cursor: Color,
    // Текст
    pub text_primary: Color,
    pub text_subtext: Color,
    pub text_secondary: Color,
    pub text_muted: Color,
    pub text_disabled: Color,
    pub text_muted_2: Color,
    pub text_muted_light: Color,
    // Акценты
    pub accent_blue: Color,
    pub accent_sapphire: Color,
    pub accent_red: Color,
    pub accent_maroon: Color,
    pub accent_green: Color,
    pub accent_yellow: Color,
    pub accent_pink: Color,
    pub accent_purple: Color,
    pub accent_orange: Color,
    pub accent_teal: Color,
    pub accent_rosewater: Color,
    // Семантика действия (dark=синий, light=ОРАНЖЕВЫЙ — plan/20)
    pub accent_action: Color,
    pub accent_action_hover: Color,
    pub accent_action_fg: Color,
    pub accent_primary: Color,
    // Состояния
    pub bg_surface_hover: Color,
    pub bg_overlay_hover: Color,
    // Glint-бордер: угловые стопы 0%/100% и средние 22%/78% (plan/20 §2)
    /// Under the pointer, and a quiet field inside a panel.
    pub raise: Color,
    /// A thin line inside a panel.
    pub line: Color,
    /// The outline of a panel, a card and a popover.
    pub ring: Color,
    /// The chosen row of a list.
    pub pill: Color,
    pub pill_ink: Color,
    pub pill_ink_2: Color,
    pub glass: Glass,
}

/// Colours of what lies on the picture behind the window.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Glass {
    /// What stands in for the picture while there is none.
    pub ground: Color,
    pub ink: Color,
    pub ink_2: Color,
    pub ink_3: Color,
    /// Under the pointer.
    pub fill: Color,
    /// Chosen or pressed.
    pub fill_2: Color,
    /// The ground of what stands in a popover: a switch, the line of a slider,
    /// a button. A light popover is nearly white, so white is not seen there.
    pub track: Color,
    pub line: Color,
    pub field: Color,
    /// Over the picture under the strip of tools.
    pub rail: Color,
    /// Over the picture inside a popover.
    pub pop: Color,
    /// The switch that is off.
    pub off: Color,
}

impl Palette {
    /// Raised grounds lie on the panel like a thinner glass: the picture that is
    /// seen through the panel goes on in them.
    pub fn on_panel(&self) -> Self {
        Self {
            raise: self.raise.veil_over(self.bg_base),
            bg_surface: self.bg_surface.veil_over(self.bg_base),
            bg_surface_hover: self.bg_surface_hover.veil_over(self.bg_base),
            ..*self
        }
    }

    /// The palette for text and marks that lie on the picture.
    pub fn on_glass(&self) -> Self {
        let g = self.glass;
        Self {
            text_primary: g.ink,
            text_subtext: g.ink_2,
            text_secondary: g.ink_2,
            text_muted: g.ink_3,
            text_disabled: g.ink_3,
            text_muted_2: g.ink_3,
            text_muted_light: g.ink_2,
            bg_surface: g.fill_2,
            bg_surface_hover: g.fill_2,
            raise: g.fill,
            line: g.line,
            ..*self
        }
    }
}

pub const DARK: Palette = Palette {
    bg_primary: Color::hex(0x0c0c0e),
    bg_base: Color::hex(0x0c0c0e),
    bg_mantle: Color::hex(0x0c0c0e),
    bg_sidebar: Color::hex(0x0f0f12),
    bg_surface: Color::hex(0x202024),
    bg_overlay: Color::hex(0x34343a),
    editor_bg: Color::hex(0x0c0c0e),
    editor_fg: Color::hex(0xdcdce0),
    editor_cursor: Color::hex(0x8fb5ff),
    text_primary: Color::hex(0xf3f3f2),
    text_subtext: Color::hex(0xacacb2),
    text_secondary: Color::hex(0xacacb2),
    text_muted: Color::hex(0x84848c),
    text_disabled: Color::hex(0x5c5c64),
    text_muted_2: Color::hex(0x84848c),
    text_muted_light: Color::hex(0xacacb2),
    accent_blue: Color::hex(0x8fb5ff),
    accent_sapphire: Color::hex(0x7fcbd6),
    accent_red: Color::hex(0xff8080),
    accent_maroon: Color::hex(0xea9a92),
    accent_green: Color::hex(0x7ed9a3),
    accent_yellow: Color::hex(0xe4c08c),
    accent_pink: Color::hex(0xe29cbd),
    accent_purple: Color::hex(0xc6abff),
    accent_orange: Color::hex(0xffb48c),
    accent_teal: Color::hex(0x8fd0b4),
    accent_rosewater: Color::hex(0xf0d9cf),
    accent_action: Color::hex(0x8fb5ff),
    accent_action_hover: Color::hex(0xa9c6ff),
    accent_action_fg: Color::hex(0x0b1730),
    accent_primary: Color::hex(0x8fb5ff),
    bg_surface_hover: Color::hex(0x28282d),
    bg_overlay_hover: Color::hex(0x3e3e45),
    raise: Color::hex(0x17171a),
    line: Color::hex(0x1e1e22),
    ring: Color::hex_a(0xffffff, 0.13),
    pill: Color::hex(0xf4f3f0),
    pill_ink: Color::hex(0x131315),
    pill_ink_2: Color::hex(0x5c5c61),
    glass: Glass {
        ground: Color::hex(0x2c3038),
        ink: Color::hex(0xffffff),
        ink_2: Color::hex_a(0xffffff, 0.93),
        ink_3: Color::hex_a(0xffffff, 0.74),
        fill: Color::hex_a(0xffffff, 0.11),
        fill_2: Color::hex_a(0xffffff, 0.18),
        track: Color::hex_a(0xffffff, 0.11),
        line: Color::hex_a(0xffffff, 0.1),
        field: Color::hex_a(0x000000, 0.2),
        rail: Color::hex_a(0x000000, 0.12),
        pop: Color::hex_a(0x101013, 0.24),
        off: Color::hex_a(0xffffff, 0.2),
    },
};

pub const LIGHT: Palette = Palette {
    bg_primary: Color::hex(0xfcfcfb),
    bg_base: Color::hex(0xfcfcfb),
    bg_mantle: Color::hex(0xfcfcfb),
    bg_sidebar: Color::hex(0xf8f8f6),
    bg_surface: Color::hex(0xe9e9e6),
    bg_overlay: Color::hex(0xd6d6d2),
    editor_bg: Color::hex(0xfcfcfb),
    editor_fg: Color::hex(0x2b2b30),
    editor_cursor: Color::hex(0x2f66d8),
    text_primary: Color::hex(0x18181b),
    text_subtext: Color::hex(0x54545b),
    text_secondary: Color::hex(0x54545b),
    text_muted: Color::hex(0x6d6d75),
    text_disabled: Color::hex(0x97979d),
    text_muted_2: Color::hex(0x6d6d75),
    text_muted_light: Color::hex(0x54545b),
    accent_blue: Color::hex(0x2f66d8),
    accent_sapphire: Color::hex(0x1f7f8c),
    accent_red: Color::hex(0xc93636),
    accent_maroon: Color::hex(0xb8504a),
    accent_green: Color::hex(0x1d8a4e),
    accent_yellow: Color::hex(0x8a5a14),
    accent_pink: Color::hex(0xb0467f),
    accent_purple: Color::hex(0x7440c4),
    accent_orange: Color::hex(0xb3480f),
    accent_teal: Color::hex(0x1c7a6a),
    accent_rosewater: Color::hex(0x9a5a48),
    accent_action: Color::hex(0x2f66d8),
    accent_action_hover: Color::hex(0x2556bb),
    accent_action_fg: Color::hex(0xffffff),
    accent_primary: Color::hex(0x2f66d8),
    bg_surface_hover: Color::hex(0xe0e0dc),
    bg_overlay_hover: Color::hex(0xcbcbc6),
    raise: Color::hex(0xf2f2f0),
    line: Color::hex(0xe6e6e2),
    ring: Color::hex_a(0x141418, 0.15),
    pill: Color::hex(0x19191c),
    pill_ink: Color::hex(0xffffff),
    pill_ink_2: Color::hex(0xb9b9bf),
    glass: Glass {
        ground: Color::hex(0xdde2ea),
        ink: Color::hex(0x141417),
        ink_2: Color::hex_a(0x141417, 0.84),
        ink_3: Color::hex_a(0x141417, 0.68),
        fill: Color::hex_a(0xffffff, 0.36),
        fill_2: Color::hex_a(0xffffff, 0.55),
        track: Color::hex_a(0x141418, 0.07),
        line: Color::hex_a(0x141418, 0.1),
        field: Color::hex_a(0xffffff, 0.42),
        rail: Color::hex_a(0xffffff, 0.14),
        pop: Color::hex_a(0xffffff, 0.5),
        off: Color::hex_a(0x141418, 0.2),
    },
};

/// Contrast of WCAG: 4.5 is the least for text. Both colours are opaque.
pub fn contrast(a: Color, b: Color) -> f32 {
    let light = |c: Color| {
        let [r, g, b] = [c.r, c.g, c.b].map(|v| {
            if v <= 0.040_45 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            }
        });
        0.2126 * r + 0.7152 * g + 0.0722 * b
    };
    let (a, b) = (light(a), light(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_of_both_palettes_is_readable() {
        for p in [DARK, LIGHT] {
            for ink in [p.text_primary, p.text_secondary, p.text_muted] {
                assert!(contrast(ink, p.bg_base) >= 4.5, "{ink:?}");
            }
            assert!(contrast(p.accent_action_fg, p.accent_action) >= 4.5);
            assert!(contrast(p.pill_ink, p.pill) >= 4.5);
            assert!(contrast(p.pill_ink_2, p.pill) >= 4.5);
        }
    }

    #[test]
    fn on_the_picture_only_text_marks_and_fills_change() {
        let on = DARK.on_glass();
        assert_eq!(on.text_primary, DARK.glass.ink);
        assert_eq!(on.bg_base, DARK.bg_base);
        assert_eq!(on.accent_primary, DARK.accent_primary);
    }

    #[test]
    fn a_raised_ground_looks_the_same_on_a_panel_that_hides_all() {
        for p in [DARK, LIGHT] {
            let on = p.on_panel();
            for (glass, solid) in [(on.raise, p.raise), (on.bg_surface, p.bg_surface)] {
                assert!(glass.a < 0.12, "{glass:?}");
                let seen = glass.over(p.bg_base);
                let far = [seen.r - solid.r, seen.g - solid.g, seen.b - solid.b];
                assert!(far.iter().all(|v| v.abs() < 1e-3), "{seen:?} {solid:?}");
            }
        }
    }
}
