//! The bundled themes are whole and readable.

use super::*;

#[test]
fn every_theme_has_its_colours_and_readable_text() {
    for skin in &SKINS {
        let document = document(&format!("{SCHEME}{}", skin.id)).unwrap();
        let base = if skin.dark {
            kamin_theme::DARK
        } else {
            kamin_theme::LIGHT
        };
        let p = palette(&document, skin.dark, base).unwrap();
        for fill in [p.accent_action, p.accent_action_hover] {
            assert!(
                kamin_theme::palette::contrast(p.accent_action_fg, fill) >= 4.5,
                "{}",
                skin.name
            );
        }
        for ink in [p.text_primary, p.text_secondary, p.text_muted] {
            let ratio = kamin_theme::palette::contrast(ink, p.bg_base);
            assert!(ratio >= 4.5, "{} {ink:?} {ratio}", skin.name);
        }
        assert!(!document["tokenColors"].as_array().unwrap().is_empty());
    }
}

#[test]
fn a_theme_of_an_extension_is_not_one_of_these() {
    assert!(document("C:/themes/mocha.json").is_none());
    assert!(palette(&json!({"colors": {}}), true, kamin_theme::DARK).is_none());
}
