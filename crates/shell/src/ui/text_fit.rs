//! Усечение строки под ширину с «…» ЧЕРЕЗ ИЗМЕРЕНИЕ шейпером.
//! `text_ellipsis()` в gpui ставит `TextOverflow::Truncate("…")`
//! (`vendor/gpui/src/styled.rs:83-88`), но для `.child(SharedString)` эллипсис
//! на экране не появлялся — текст просто обрезался родительским
//! `overflow_hidden` (скрин-сверка с оригиналом). Поэтому там, где многоточие
//! обязано быть видно, режем сами.

use gpui::{SharedString, Window, px};

/// Ширина строки UI-шрифтом (шейпер) — та же метрика, что у рендера.
pub fn measure(text: &str, size: f32, window: &mut Window) -> f32 {
    measure_as(text, size, gpui::FontWeight::MEDIUM, window)
}

/// То же для другого начертания.
pub fn measure_as(text: &str, size: f32, weight: gpui::FontWeight, window: &mut Window) -> f32 {
    if text.is_empty() {
        return 0.0;
    }
    let run = gpui::TextRun {
        len: text.len(),
        font: gpui::Font {
            family: crate::ui::typo::UI_FONT.into(),
            features: gpui::FontFeatures::default(),
            fallbacks: None,
            weight,
            style: gpui::FontStyle::Normal,
            // Ширина начертания у шрифтов оболочки обычная.
            stretch: gpui::FontStretch::Normal,
        },
        color: gpui::black(),
        background_color: None,
        // Поля строчного бокса вокруг фона прогона: здесь их нет.
        font_size: None,
        background_pad: Default::default(),
        background_radius: Default::default(),
        background_line_gap: false,
        background_owner: 0,
        background_border: None,
        underline: None,
        strikethrough: None,
    };
    f32::from(
        window
            .text_system()
            .shape_line(SharedString::from(text.to_string()), px(size), &[run], None)
            .width,
    )
}
