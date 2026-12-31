//! The themes a person can choose from, and what they chose: one for the dark
//! hours and one for the light ones.

use super::skins::{KAMIN_DARK, KAMIN_LIGHT};
use kamin_theme::{Palette, ThemeKind};
use serde::{Deserialize, Serialize};

const KEY: &str = "wardrobe";
/// Comes with the KBridge extension.
const KBRIDGE_DARK: &str = "claude-bridge-dark";
/// How many cards the first page of the Style window shows.
const RECENT: usize = 3;

/// A theme of the program or of an extension.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Theme {
    pub id: String,
    pub name: String,
    /// The extension it came with.
    pub from: String,
    /// The file. Empty: one of the two palettes of the program.
    pub path: String,
    pub dark: bool,
}

/// A set of file icons.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IconPack {
    pub id: String,
    pub name: String,
    pub from: String,
    pub path: String,
}

/// What a card shows of a theme: the panel, what is raised on it, text, accent.
pub type Sample = [kamin_theme::Color; 4];

pub(crate) fn sample(p: &Palette) -> Sample {
    [p.bg_base, p.bg_surface, p.text_secondary, p.accent_primary]
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Wardrobe {
    dark: String,
    light: String,
    /// The last ones worn, the newest first.
    pub recent: Vec<String>,
}

impl Default for Wardrobe {
    fn default() -> Self {
        Self {
            dark: KAMIN_DARK.into(),
            light: KAMIN_LIGHT.into(),
            recent: [KAMIN_DARK, KBRIDGE_DARK, KAMIN_LIGHT]
                .map(String::from)
                .into(),
        }
    }
}

impl Wardrobe {
    /// `worn`: the theme of an extension that an older version was left in.
    pub(crate) fn load(worn: Option<(&str, bool)>) -> Self {
        if let Some(saved) = crate::layout_store::load_raw_key(KEY)
            .and_then(|saved| serde_json::from_value(saved).ok())
        {
            return saved;
        }
        let mut new = Self::default();
        if let Some((id, dark)) = worn {
            new.wear(id, dark);
        }
        new
    }

    pub(crate) fn is_saved() -> bool {
        crate::layout_store::load_raw_key(KEY).is_some()
    }

    pub(crate) fn save(&self) {
        crate::layout_store::save_patch(serde_json::json!({ KEY: self }));
    }

    /// The theme for the hours of `kind`.
    pub(crate) fn of(&self, kind: ThemeKind) -> &str {
        match kind {
            ThemeKind::Dark => &self.dark,
            ThemeKind::Light => &self.light,
        }
    }

    pub(crate) fn wear(&mut self, id: &str, dark: bool) {
        let place = if dark {
            &mut self.dark
        } else {
            &mut self.light
        };
        *place = id.into();
        if !self.recent.iter().any(|recent| recent == id) {
            self.recent.insert(0, id.into());
            self.recent.truncate(RECENT);
        }
    }

    /// The extension of a theme is gone.
    pub(crate) fn forget(&mut self, kind: ThemeKind) {
        let own = Self::default();
        match kind {
            ThemeKind::Dark => self.dark = own.dark,
            ThemeKind::Light => self.light = own.light,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_brightness_keeps_its_own_theme() {
        let mut wardrobe = Wardrobe::default();
        wardrobe.wear("nord", true);
        wardrobe.wear("latte", false);
        assert_eq!(wardrobe.of(ThemeKind::Dark), "nord");
        assert_eq!(wardrobe.of(ThemeKind::Light), "latte");
        assert_eq!(wardrobe.recent, ["latte", "nord", KAMIN_DARK]);
        wardrobe.forget(ThemeKind::Dark);
        assert_eq!(wardrobe.of(ThemeKind::Dark), KAMIN_DARK);
        assert_eq!(wardrobe.of(ThemeKind::Light), "latte");
    }

    #[test]
    fn wearing_a_recent_theme_leaves_the_cards_in_their_places() {
        let mut wardrobe = Wardrobe::default();
        let before = wardrobe.recent.clone();
        wardrobe.wear(KAMIN_LIGHT, false);
        assert_eq!(wardrobe.recent, before);
    }
}
