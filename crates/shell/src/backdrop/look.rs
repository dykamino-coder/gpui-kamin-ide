//! What the person chose for the picture behind the window.

use super::photos;
use super::prepare::Recipe;
use serde::{Deserialize, Serialize};

const KEY: &str = "backdrop";
pub(crate) const MOST_BLUR: f32 = 110.0;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Look {
    /// The name of a built-in photo or the path of the person's own. Empty: a
    /// plain colour.
    pub photo: String,
    pub blur: f32,
    pub depth: f32,
    /// The path of the person's own photo, shown or not.
    pub own: String,
}

impl Default for Look {
    fn default() -> Self {
        Self {
            photo: photos::BUILT_IN[0].0.into(),
            blur: 44.0,
            depth: 40.0,
            own: String::new(),
        }
    }
}

impl Look {
    pub(crate) fn load() -> Self {
        crate::layout_store::load_raw_key(KEY)
            .and_then(|saved| serde_json::from_value(saved).ok())
            .unwrap_or_default()
    }

    pub(crate) fn save(&self) {
        crate::layout_store::save_patch(serde_json::json!({ KEY: self }));
    }

    pub(super) fn recipe(&self, dark: bool) -> Recipe {
        Recipe {
            blur: self.blur.clamp(0.0, MOST_BLUR),
            depth: self.depth,
            dark,
            // A picture with little blur keeps details; without a graphics
            // card its pixels are copied, not smoothed, and must stay small.
            longest: match crate::web::software_render() {
                true => 1280,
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
}
