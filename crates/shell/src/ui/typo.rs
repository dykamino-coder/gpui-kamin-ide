//! The fonts of the interface and the OpenType features in use.

use std::sync::Arc;

use gpui::{Font, FontFeatures, FontWeight};

/// Шрифт интерфейса.
pub const UI_FONT: &str = "Geist";

/// The weight of plain text.
pub const UI_WEIGHT: f32 = 430.0;

fn with_feature(feature: &str, weight: FontWeight) -> Font {
    Font {
        features: FontFeatures(Arc::new(vec![(feature.to_string(), 1)])),
        weight,
        ..gpui::font(UI_FONT)
    }
}

/// Шрифт корня окна и слоя оверлеев.
pub(crate) fn ui_font() -> Font {
    tnum(FontWeight(UI_WEIGHT))
}

/// Шрифт UI с моноширинными цифрами (`font-variant-numeric: tabular-nums`).
/// В OpenType это фича `tnum` — её просит пилюля версии на Welcome
/// (`WelcomePlaceholder.module.css:65`).
pub fn tnum(weight: FontWeight) -> Font {
    with_feature("tnum", weight)
}

/// Шрифт UI с включённой стилистикой `ss01` (заголовки секций).
pub fn ss01(weight: FontWeight) -> Font {
    with_feature("ss01", weight)
}
