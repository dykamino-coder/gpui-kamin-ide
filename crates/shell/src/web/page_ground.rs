//! The flat colour the pages of extensions are painted on.
//!
//! Chromium smooths text in colour only over a ground it knows to be opaque, so
//! a page is given one: the colour of the panels without the picture that shows
//! through them. The window takes that colour away again and leaves its own
//! panel in its place (`gpui::SPRITE_KEYED`), so the page needs to know neither
//! the picture nor where it stands over it.

use kamin_theme::{Color, Palette, current_palette};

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

/// The ink of a label on a filled button: never quite the ground, or the window
/// would take it for the ground and the button would have holes.
pub(crate) fn ink(p: &Palette, mut colour: Color) -> Color {
    let ground = levels(p).map(|v| f32::from(v) / 255.0);
    let near = |a: f32, b: f32| (a - b).abs() < 1.5 / 255.0;
    if near(colour.r, ground[0]) && near(colour.g, ground[1]) && near(colour.b, ground[2]) {
        let away = if ground[1] < 0.5 { 3.0 } else { -3.0 } / 255.0;
        for (v, from) in [&mut colour.r, &mut colour.g, &mut colour.b]
            .into_iter()
            .zip(ground)
        {
            *v = from + away;
        }
    }
    colour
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
    // The ground of the panels and the one before it, of the window's thread.
    thread_local!(static LAST: std::cell::Cell<Option<([u8; 3], [u8; 3])>> = const { std::cell::Cell::new(None) });
    super::is_clear(id).then(|| {
        let (now, before) = follow(LAST.get(), levels(current_palette()));
        LAST.set(Some((now, before)));
        gpui::page_ground(now, before)
    })
}

/// A page keeps showing the ground before until it has painted the new one.
fn follow(last: Option<([u8; 3], [u8; 3])>, now: [u8; 3]) -> ([u8; 3], [u8; 3]) {
    match last {
        Some((was, before)) if was == now => (now, before),
        Some((was, _)) => (now, was),
        None => (now, now),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_ground_is_whole_levels_and_never_the_black_of_a_lost_frame() {
        assert_eq!(css(&kamin_theme::DARK), "#0c0c0e");
        assert_eq!(css(&kamin_theme::LIGHT), "#fcfcfb");
        let black = Palette {
            bg_base: Color::hex(0),
            ..kamin_theme::DARK
        };
        assert_eq!(css(&black), "#010101");
    }

    #[test]
    fn the_ground_before_goes_along_until_the_next_change() {
        let (a, b, c) = ([12; 3], [252; 3], [40; 3]);
        let first = follow(None, a);
        assert_eq!(first, (a, a));
        let second = follow(Some(first), b);
        assert_eq!(second, (b, a));
        assert_eq!(follow(Some(second), b), (b, a));
        assert_eq!(follow(Some(second), c), (c, b));
    }

    #[test]
    fn a_label_keeps_its_ink_unless_it_is_the_ground() {
        let p = &kamin_theme::DARK;
        assert_eq!(ink(p, p.pill_ink), p.pill_ink);
        let own = ink(p, p.bg_base);
        assert!((own.g - p.bg_base.g) * 255.0 > 2.0, "{own:?}");
    }
}
