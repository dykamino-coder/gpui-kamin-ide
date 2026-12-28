//! Типографские хелперы: OpenType-фичи заголовков.
//!
//! Оригинал (`SessionsMode.module.css`, `FileTreeHeader`, `CustomizeMode`):
//! секционные заголовки идут `font-feature-settings: "ss01"` +
//! `letter-spacing: 0.08em` + `text-transform: uppercase`.
//! `ss01` включаем через `Font.features`; **letter-spacing gpui не
//! поддерживает вовсе** (в `TextStyle` поля нет) — это отмеченное
//! отклонение, а не забытая правка: заголовок выходит ~6px уже
//! оригинального на 8 символах.

use std::sync::Arc;

use gpui::{Font, FontFeatures, FontWeight};

/// Шрифт интерфейса.
pub const UI_FONT: &str = "Bricolage Grotesque";

fn with_feature(feature: &str, weight: FontWeight) -> Font {
    Font {
        features: FontFeatures(Arc::new(vec![(feature.to_string(), 1)])),
        weight,
        ..gpui::font(UI_FONT)
    }
}

/// Шрифт корня окна и слоя оверлеев.
pub(crate) fn ui_font() -> Font {
    tnum(FontWeight::NORMAL)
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
