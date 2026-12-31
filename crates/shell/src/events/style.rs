//! Events of what the program looks like: themes, file icons, the picture.

use crate::backdrop::{Hsv, Look, Picture};
use crate::theme::catalog::{IconPack, Sample, Theme};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Clone)]
pub enum StyleEvent {
    /// "dark", "light" or "system": the theme chosen for it is worn.
    Brightness(&'static str),
    /// The Style window shows all themes (`true`) or its first page.
    AllThemes(bool),
    /// Wear the theme with this id from now on.
    Wear(String),
    WearIcons(String),
    /// The themes and the icons of the extensions.
    Themes(Vec<Theme>),
    IconPacks(Vec<IconPack>),
    /// A theme was read: (id, dark, the whole document or why not).
    ThemeRead(String, bool, Result<Value, String>),
    IconsRead(String, Box<crate::icon_theme::IconTheme>),
    /// What the cards of the Style window show of a theme and of icons.
    ThemeSample(String, Sample),
    IconsSample(String, Vec<PathBuf>),
    /// Another picture behind the window. `true`: it stays, `false`: the
    /// person still moves the slider.
    Picture(Look, bool),
    /// The panels stand as islands (`true`) or are joined.
    Islands(bool),
    PictureReady(Option<Picture>),
    /// How much the panels hide of the picture, in percent; the flag as above.
    Panels(f32, bool),
    /// Use the given percentage or return to Windows. Save on release.
    InterfaceSize(Option<u16>, bool),
    /// Which colour of the background the field of colours changes.
    ColourOf(usize),
    Colour(Hsv, bool),
    AskOwnPhoto,
    /// A photo of the person was read: its path, a small copy, whether to show
    /// it now.
    OwnPhoto(String, Arc<gpui::RenderImage>, bool),
}

impl StyleEvent {
    /// For the journal of frames.
    pub(crate) fn name(&self) -> &'static str {
        match self {
            Self::Brightness(..) => "host/Style/Brightness",
            Self::AllThemes(..) => "host/Style/AllThemes",
            Self::Wear(..) => "host/Style/Wear",
            Self::WearIcons(..) => "host/Style/WearIcons",
            Self::Themes(..) => "host/Style/Themes",
            Self::IconPacks(..) => "host/Style/IconPacks",
            Self::ThemeRead(..) => "host/Style/ThemeRead",
            Self::IconsRead(..) => "host/Style/IconsRead",
            Self::ThemeSample(..) => "host/Style/ThemeSample",
            Self::IconsSample(..) => "host/Style/IconsSample",
            Self::Picture(..) => "host/Style/Picture",
            Self::Islands(..) => "host/Style/Islands",
            Self::PictureReady(..) => "host/Style/PictureReady",
            Self::InterfaceSize(..) => "host/Style/InterfaceSize",
            Self::Panels(..) => "host/Style/Panels",
            Self::ColourOf(..) => "host/Style/ColourOf",
            Self::Colour(..) => "host/Style/Colour",
            Self::AskOwnPhoto => "host/Style/AskOwnPhoto",
            Self::OwnPhoto(..) => "host/Style/OwnPhoto",
        }
    }
}
