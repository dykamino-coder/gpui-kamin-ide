//! The flat colour the pages of extensions are painted on.
//!
//! Chromium smooths text in colour only over a ground it knows to be opaque, so
//! a page is given one: the colour of the panels without the picture that shows
//! through them. The window takes that colour away again and leaves its own
//! panel in its place (`gpui::SPRITE_KEYED`), so the page needs to know neither
//! the picture nor where it stands over it.

use kamin_theme::{Palette, current_palette};

/// As the page holds it: whole levels. A lost frame is read back as pure black
/// (`blank_probe`), so no ground is.
fn levels(p: &Palette) -> [u8; 3] {
    let level = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    let ground = [p.bg_base.r, p.bg_base.g, p.bg_base.b].map(level);
    if ground == [0; 3] { [1; 3] } else { ground }
}

/// For the style of the page.
pub(crate) fn css(p: &Palette) -> String {
    let [r, g, b] = levels(p);
    format!("#{r:02x}{g:02x}{b:02x}")
}

/// For what Chromium shows where the page is not laid out yet. A site expects
/// paper under it, and gets ours.
pub(super) fn before_layout(id: &str) -> u32 {
    if super::is_clear(id) {
        let [r, g, b] = levels(current_palette());
        u32::from_be_bytes([0xFF, r, g, b])
    } else {
        0xFF1E1E2E
    }
}

/// What the window takes away from the page; a site stays as it is.
pub(super) fn key(id: &str) -> Option<gpui::Rgba> {
    super::is_clear(id).then(|| {
        let [r, g, b] = levels(current_palette()).map(|v| f32::from(v) / 255.0);
        gpui::Rgba { r, g, b, a: 1.0 }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_ground_is_whole_levels_and_never_the_black_of_a_lost_frame() {
        assert_eq!(css(&kamin_theme::DARK), "#0c0c0e");
        assert_eq!(css(&kamin_theme::LIGHT), "#fcfcfb");
        let black = Palette {
            bg_base: kamin_theme::Color::hex(0),
            ..kamin_theme::DARK
        };
        assert_eq!(css(&black), "#010101");
    }
}
