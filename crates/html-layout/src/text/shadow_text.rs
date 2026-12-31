//! Текст копии для тени или маски: пробелы схлопнуты так же, как в абзаце,
//! чтобы копия совпала с нарисованным текстом.

/// Схлопывание пробелов для тени — той же формы, что и в абзаце.
pub fn normalize_for_shadow(raw: &str) -> String {
    crate::text::inline::normalization::normalize_spaces(raw)
}

#[test]
fn shadow_uses_paragraph_breaks() {
    assert_eq!(normalize_for_shadow("日\n本 A\nB"), "日本 A B");
    assert_eq!(normalize_for_shadow("日 本"), "日 本");
}
