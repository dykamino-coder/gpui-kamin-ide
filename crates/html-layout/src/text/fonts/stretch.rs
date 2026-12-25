//! Ширина начертания лиц `@font-face`: разбор дескриптора `font-stretch` в отрезок процентов
//! (css-fonts-4 §font-stretch-desc).

/// Ширина из дескриптора `font-stretch` правила `@font-face` — отрезок в
/// процентах (css-fonts-4 §font-stretch-desc). Одно значение даёт вырожденный
/// отрезок, пропуск и негодная запись — `normal`.
pub(super) fn stretch_desc(value: Option<&str>) -> (f32, f32) {
    fn one(word: &str) -> Option<f32> {
        Some(match word.trim().to_ascii_lowercase().as_str() {
            "ultra-condensed" => 50.0,
            "extra-condensed" => 62.5,
            "condensed" => 75.0,
            "semi-condensed" => 87.5,
            "normal" => 100.0,
            "semi-expanded" => 112.5,
            "expanded" => 125.0,
            "extra-expanded" => 150.0,
            "ultra-expanded" => 200.0,
            pct => pct.strip_suffix('%')?.trim().parse::<f32>().ok()?,
        })
    }
    let Some(value) = value else {
        return (100.0, 100.0);
    };
    let mut parts = value.split_whitespace().filter_map(one);
    let Some(lo) = parts.next() else {
        return (100.0, 100.0);
    };
    let hi = parts.next().unwrap_or(lo);
    (lo.min(hi), lo.max(hi))
}
