//! Contrast of both palettes, and what glass changes in them.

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
