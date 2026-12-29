//! What the program looks like, as far as the window keeps it: the themes and
//! file icons there are, what is worn, the picture and the Style window.

mod wear;
mod window;

use crate::backdrop::{Hsv, Look};
use crate::icon_theme::{self, CATPPUCCIN, Icons, OUTLINE};
use crate::theme::catalog::{IconPack, Sample, Theme, Wardrobe, sample};
use crate::theme::skins;
use gpui::{Entity, RenderImage, Subscription};
use gpui_component::input::InputState;
use kamin_theme::ThemeKind;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

pub struct Style {
    pub(crate) size: crate::interface_size::Scale,
    /// "dark", "light" or "system".
    pub(crate) choice: &'static str,
    /// The brightness whose theme is worn or asked for.
    pub(crate) hours: ThemeKind,
    pub(crate) wardrobe: Wardrobe,
    /// Ours, then those of the extensions.
    pub(crate) themes: Vec<Theme>,
    /// The extensions have said once what they bring.
    known: bool,
    /// A theme that is not one of the two palettes of the program.
    worn: Option<String>,
    /// The theme that was asked for last: an answer to an earlier choice does
    /// not win over it.
    asked: Option<String>,
    pub(crate) packs: Vec<IconPack>,
    pub(crate) icons: String,
    icons_asked: Option<String>,
    /// What the cards show.
    pub(crate) samples: HashMap<String, Sample>,
    pub(crate) pack_samples: HashMap<String, Vec<PathBuf>>,
    pub(crate) look: Look,
    /// The colour of the background that the field changes, and where it stands
    /// in the field.
    pub(crate) picked: (usize, Hsv),
    /// A small copy of the photo of the person.
    pub(crate) own_photo: Option<Arc<RenderImage>>,
    /// The Style window shows all themes.
    pub(crate) all: bool,
    pub(crate) find: Option<Entity<InputState>>,
    pub(crate) find_sub: Option<Subscription>,
    pub(crate) query: String,
}

pub(super) fn name_of(hours: ThemeKind) -> &'static str {
    match hours {
        ThemeKind::Dark => "dark",
        ThemeKind::Light => "light",
    }
}

pub(super) fn kind_of(dark: bool) -> ThemeKind {
    if dark {
        ThemeKind::Dark
    } else {
        ThemeKind::Light
    }
}

const JOINED: &str = "joinedPanels";

pub(super) fn set_islands(on: bool) {
    crate::ui::motion::layout::choose(on);
    crate::layout_store::save_patch(serde_json::json!({ JOINED: !on }));
    kamin_theme::bump_generation();
}

fn saved(key: &str) -> Option<String> {
    Some(crate::layout_store::load_raw_key(key)?.as_str()?.into())
}

impl Style {
    /// With the brightness of the first frame.
    pub(crate) fn load() -> (Self, ThemeKind) {
        let worn = crate::theme_sync::kept_theme().map(|(id, dark, _)| (id, dark));
        let choice = saved("themeChoice").unwrap_or_default();
        let hours = match &worn {
            Some((_, dark)) => kind_of(*dark),
            None => kind_of(choice != "light"),
        };
        // An older version followed the system only with the two palettes of the
        // program: whoever wore a theme of an extension did not.
        let follows = choice == "system" && (worn.is_none() || Wardrobe::is_saved());
        let icons = saved("iconThemeId").filter(|id| id == OUTLINE);
        if icons.is_some() {
            icon_theme::set_active(Icons::Outline);
        }
        let joined = crate::layout_store::load_raw_key(JOINED).and_then(|on| on.as_bool());
        kamin_metrics::set_islands(!joined.unwrap_or(false));
        let themes = skins::all();
        let samples = (themes.iter())
            .filter_map(|theme| Some((theme.id.clone(), own_sample(theme)?)))
            .collect();
        let look = Look::load();
        crate::backdrop::set_panels(look.panels);
        let style = Self {
            size: crate::interface_size::Scale::initial(),
            choice: if follows { "system" } else { name_of(hours) },
            hours,
            wardrobe: Wardrobe::load(worn.as_ref().map(|(id, dark)| (id.as_str(), *dark))),
            themes,
            known: false,
            worn: worn.map(|(id, _)| id),
            asked: None,
            packs: icon_theme::own_packs(),
            icons: icons.unwrap_or_else(|| CATPPUCCIN.into()),
            icons_asked: None,
            samples,
            pack_samples: HashMap::new(),
            picked: picked(&look, 0),
            look,
            own_photo: None,
            all: false,
            find: None,
            find_sub: None,
            query: String::new(),
        };
        (style, hours)
    }

    pub(super) fn theme(&self, id: &str) -> Option<&Theme> {
        self.themes.iter().find(|theme| theme.id == id)
    }

    /// The theme on the screen.
    pub(crate) fn worn(&self) -> &str {
        self.wardrobe.of(self.hours)
    }
}

/// The field of colours at one colour of the background.
pub(super) fn picked(look: &Look, number: usize) -> (usize, Hsv) {
    let colours = look.colours();
    let number = number.min(colours.len().saturating_sub(1));
    let colour = colours.get(number).copied();
    (number, colour.map_or(Hsv([0.0; 3]), Hsv::from))
}

/// Of a theme that comes with the program.
fn own_sample(theme: &Theme) -> Option<Sample> {
    let own = *kind_of(theme.dark).palette_base();
    if theme.path.is_empty() {
        return Some(sample(&own));
    }
    let palette = skins::palette(&skins::document(&theme.path)?, theme.dark, own)?;
    Some(sample(&palette))
}
