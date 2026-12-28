//! The themes that come with the program besides Kamin Dark and Kamin Light.
//! Each is thirteen colours; as a theme of an extension it is a document in the
//! form of VS Code, so everything that wears themes wears these too.

use crate::theme::catalog::Theme;
use crate::theme::color_math::mixc;
use crate::theme::resolve::parse_theme_hex;
use kamin_theme::{Color, Palette};
use serde_json::{Value, json};

/// What stands in the place of the path of a theme file.
const SCHEME: &str = "kamin:";
/// The key of a document that holds the thirteen colours.
const KEY: &str = "kamin";

struct Skin {
    id: &'static str,
    name: &'static str,
    from: &'static str,
    dark: bool,
    /// Sheet, raised, raised more; three inks; accent; keyword, string,
    /// function, type, comment, number.
    colors: &'static str,
}

const SKINS: [Skin; 9] = [
    Skin {
        id: "kamin.mocha",
        name: "Catppuccin Mocha",
        from: "Catppuccin",
        dark: true,
        colors: "#1e1e2e #292a3c #363749 #cdd6f4 #bac2de #9399b2 #cba6f7 #cba6f7 #a6e3a1 #89b4fa #f9e2af #7f849c #fab387",
    },
    Skin {
        id: "kamin.one-dark",
        name: "One Dark Pro",
        from: "One Dark Pro",
        dark: true,
        colors: "#282c34 #31363f #3b404b #d7dae0 #abb2bf #949ba8 #61afef #c678dd #98c379 #61afef #e5c07b #838a97 #d19a66",
    },
    Skin {
        id: "kamin.dracula",
        name: "Dracula",
        from: "Dracula",
        dark: true,
        colors: "#282a36 #323544 #414558 #f8f8f2 #cfd0da #a0a5c0 #bd93f9 #ff79c6 #f1fa8c #50fa7b #8be9fd #8490bd #bd93f9",
    },
    Skin {
        id: "kamin.nord",
        name: "Nord",
        from: "Nord",
        dark: true,
        colors: "#2e3440 #3b4252 #434c5e #eceff4 #d8dee9 #a7b1c2 #88c0d0 #81a1c1 #a3be8c #88c0d0 #8fbcbb #8792a8 #b48ead",
    },
    Skin {
        id: "kamin.tokyo",
        name: "Tokyo Night",
        from: "Tokyo Night",
        dark: true,
        colors: "#1a1b26 #24263a #2f334d #c8d3f5 #a9b1d6 #868db5 #7aa2f7 #bb9af7 #9ece6a #7aa2f7 #2ac3de #6f78a8 #ff9e64",
    },
    Skin {
        id: "kamin.gruvbox",
        name: "Gruvbox Dark",
        from: "Gruvbox",
        dark: true,
        colors: "#282828 #32302f #45403d #ebdbb2 #d5c4a1 #a89984 #fe8019 #fb4934 #b8bb26 #fabd2f #8ec07c #968a7c #d3869b",
    },
    Skin {
        id: "kamin.latte",
        name: "Catppuccin Latte",
        from: "Catppuccin",
        dark: false,
        colors: "#f5f6fa #e9ebf1 #dce0e8 #3c3f58 #55586f #666a82 #7a2fe0 #7a2fe0 #2f7d20 #1a59d6 #955c0a #6c6f85 #b8470a",
    },
    Skin {
        id: "kamin.github-light",
        name: "GitHub Light",
        from: "GitHub Theme",
        dark: false,
        colors: "#ffffff #f6f8fa #eaeef2 #1f2328 #4b535d #656d76 #0969da #cf222e #0a3069 #8250df #953800 #6e7781 #0550ae",
    },
    Skin {
        id: "kamin.solarized",
        name: "Solarized Light",
        from: "Solarized",
        dark: false,
        colors: "#fdf6e3 #f3ecd9 #e8e0cb #37474d #55666d #657277 #1f78b8 #657a00 #1f7f78 #1f78b8 #9a7200 #6f7b7c #bb2f7a",
    },
];

/// The two of the program itself.
pub(crate) const KAMIN_DARK: &str = "kamin.dark";
pub(crate) const KAMIN_LIGHT: &str = "kamin.light";

pub(crate) fn all() -> Vec<Theme> {
    let own = |id: &str, name: &str, dark| Theme {
        id: id.into(),
        name: name.into(),
        from: "Built in".into(),
        path: String::new(),
        dark,
    };
    let mut all = vec![
        own(KAMIN_DARK, "Kamin Dark", true),
        own(KAMIN_LIGHT, "Kamin Light", false),
    ];
    all.extend(SKINS.iter().map(|skin| Theme {
        id: skin.id.into(),
        name: skin.name.into(),
        from: skin.from.into(),
        path: format!("{SCHEME}{}", skin.id),
        dark: skin.dark,
    }));
    all
}

/// The document of the theme that `path` stands for, if it is one of these.
pub(crate) fn document(path: &str) -> Option<Value> {
    let id = path.strip_prefix(SCHEME)?;
    let skin = SKINS.iter().find(|skin| skin.id == id)?;
    let c: Vec<&str> = skin.colors.split(' ').collect();
    let token =
        |scope: &str, i: usize| json!({ "scope": scope, "settings": { "foreground": c[i] } });
    Some(json!({
        KEY: c,
        "colors": {
            "editor.background": c[0],
            "sideBar.background": c[0],
            "panel.background": c[0],
            "editorWidget.background": c[1],
            "dropdown.background": c[1],
            "input.background": c[1],
            "list.hoverBackground": c[1],
            "list.activeSelectionBackground": c[2],
            "foreground": c[3],
            "editor.foreground": c[3],
            "descriptionForeground": c[5],
            "disabledForeground": c[5],
            "textLink.foreground": c[6],
            "focusBorder": c[6],
            "button.background": c[6],
            "button.foreground": if skin.dark { c[0] } else { "#ffffff" },
        },
        "tokenColors": [
            token("keyword, storage, keyword.control.directive, entity.name.tag, markup.heading", 7),
            token("string, string.regexp, markup.inline.raw", 8),
            token("entity.name.function, support.function, entity.name.label, markup.underline.link", 9),
            token("entity.name.type, support.type, entity.other.attribute-name", 10),
            token("comment, comment.block.documentation", 11),
            token("constant, constant.numeric, constant.language, constant.character.escape, constant.other.symbol", 12),
            token("variable, support.variable.property, keyword.operator, punctuation", 3),
        ],
    }))
}

/// The same for the id of a theme.
pub(crate) fn document_of(id: &str) -> Option<Value> {
    document(&format!("{SCHEME}{id}"))
}

/// The palette of such a document over `base`.
pub(crate) fn palette(document: &Value, dark: bool, base: Palette) -> Option<Palette> {
    let colors: Vec<Color> = (document.get(KEY)?.as_array()?.iter())
        .map(|color| parse_theme_hex(color.as_str()?))
        .collect::<Option<_>>()?;
    let &[
        sheet,
        raised,
        more,
        ink,
        ink_2,
        ink_3,
        accent,
        key,
        string,
        function,
        kind,
        _,
        number,
    ] = colors.as_slice()
    else {
        return None;
    };
    let on_accent = if dark { sheet } else { Color::hex(0xff_ffff) };
    Some(Palette {
        bg_primary: sheet,
        bg_base: sheet,
        bg_mantle: sheet,
        bg_sidebar: mixc(sheet, raised, 0.4),
        bg_surface: more,
        bg_surface_hover: mixc(more, ink, 0.06),
        bg_overlay: mixc(more, ink, 0.12),
        bg_overlay_hover: mixc(more, ink, 0.18),
        editor_bg: sheet,
        editor_fg: ink,
        editor_cursor: accent,
        text_primary: ink,
        text_subtext: ink_2,
        text_secondary: ink_2,
        text_muted: ink_3,
        text_disabled: mixc(ink_3, sheet, 0.35),
        text_muted_2: ink_3,
        text_muted_light: ink_2,
        accent_blue: function,
        accent_purple: key,
        accent_orange: number,
        accent_teal: string,
        accent_sapphire: kind,
        accent_action: accent,
        accent_action_hover: mixc(accent, ink, 0.18),
        accent_action_fg: on_accent,
        accent_primary: accent,
        raise: raised,
        line: more,
        pill: ink,
        pill_ink: sheet,
        pill_ink_2: mixc(sheet, ink, 0.35),
        glass: over_glass(sheet, dark, base.glass),
        ..base
    })
}

/// Popovers take on a little of the colour of the panels.
pub(crate) fn over_glass(
    sheet: Color,
    dark: bool,
    glass: kamin_theme::Glass,
) -> kamin_theme::Glass {
    let a = if dark { 0.34 } else { 0.56 };
    kamin_theme::Glass {
        pop: Color { a, ..sheet },
        ..glass
    }
}

#[cfg(test)]
mod tests {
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
}
