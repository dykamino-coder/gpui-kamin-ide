//! What the person chose for the picture behind the window.

use super::photos;
use super::prepare::Recipe;
use super::tint::Tint;
use serde::{Deserialize, Serialize};

const KEY: &str = "backdrop";
pub(crate) const MOST_BLUR: f32 = 110.0;

/// What the picture is made of.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Kind {
    Photo,
    /// From the top left corner to the bottom right one.
    Gradient,
    /// A light in each of these two corners.
    Corners,
    #[serde(rename = "color")]
    Colour,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Look {
    pub kind: Kind,
    /// The name of a built-in photo or the path of the person's own. Empty: a
    /// plain colour.
    pub photo: String,
    pub blur: f32,
    pub depth: f32,
    /// The path of the person's own photo, shown or not.
    pub own: String,
    pub gradient: [Tint; 2],
    pub corners: [Tint; 2],
    pub color: [Tint; 1],
    /// How far the lights of the corners reach, 0 to 100.
    pub reach: f32,
    /// How much the panels hide of the picture, in percent.
    pub panels: f32,
}

impl Default for Look {
    fn default() -> Self {
        Self {
            kind: Kind::Photo,
            photo: photos::BUILT_IN[0].0.into(),
            blur: 44.0,
            depth: 40.0,
            own: String::new(),
            gradient: [Tint::hex(0x2b3a67), Tint::hex(0xe8a87c)],
            corners: [Tint::hex(0x4f7cff), Tint::hex(0xff5fa2)],
            color: [Tint::hex(0x1c2f57)],
            reach: 60.0,
            panels: 90.0,
        }
    }
}

impl Look {
    pub(crate) fn load() -> Self {
        Self::of(crate::layout_store::load_raw_key(KEY))
    }

    fn of(saved: Option<serde_json::Value>) -> Self {
        saved
            .and_then(|saved| serde_json::from_value(saved).ok())
            .unwrap_or_default()
    }

    pub(super) fn on_disk(layout: &serde_json::Value) -> Self {
        Self::of(layout.get(KEY).cloned())
    }

    pub(crate) fn save(&self) {
        crate::layout_store::save_patch(serde_json::json!({ KEY: self }));
    }

    /// The colours of what is shown; a photo has none.
    pub(crate) fn colours(&self) -> &[Tint] {
        match self.kind {
            Kind::Photo => &[],
            Kind::Gradient => &self.gradient,
            Kind::Corners => &self.corners,
            Kind::Colour => &self.color,
        }
    }

    /// The same with other colours.
    pub(crate) fn coloured(&self, change: impl FnOnce(&mut [Tint])) -> Self {
        let mut look = self.clone();
        change(match look.kind {
            Kind::Photo => &mut [],
            Kind::Gradient => &mut look.gradient,
            Kind::Corners => &mut look.corners,
            Kind::Colour => &mut look.color,
        });
        look
    }

    pub(super) fn recipe(&self, dark: bool) -> Recipe {
        self.recipe_for(dark, crate::web::software_render())
    }

    pub(super) fn recipe_for(&self, dark: bool, software: bool) -> Recipe {
        Recipe {
            blur: self.blur.clamp(0.0, MOST_BLUR),
            depth: self.depth,
            dark,
            // A picture with little blur keeps details; without a graphics
            // card its pixels are copied, not smoothed, and must stay small.
            longest: match software {
                true => 1280,
                false if self.kind != Kind::Photo => 320,
                false if self.blur < 24.0 => 760,
                false => 420,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_partly_written_choice_takes_the_rest_from_the_default() {
        let look: Look = serde_json::from_value(serde_json::json!({"blur": 12.0})).unwrap();
        assert_eq!((look.blur, look.depth), (12.0, Look::default().depth));
        assert_eq!(look.photo, Look::default().photo);
    }

    #[test]
    fn a_colour_is_changed_only_in_what_is_shown() {
        let look = Look {
            kind: Kind::Corners,
            ..Look::default()
        };
        let next = look.coloured(|colours| colours[1] = Tint::hex(0x010203));
        assert_eq!(next.colours(), [look.corners[0], Tint::hex(0x010203)]);
        assert_eq!((next.gradient, next.color), (look.gradient, look.color));
        let saved = serde_json::to_value(&next).unwrap();
        assert_eq!(saved["corners"][1], "#010203");
        assert_eq!(serde_json::from_value::<Look>(saved).unwrap(), next);
    }
}
