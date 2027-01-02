//! Природные размеры встроенного SVG-ресурса из разметки, без CSS sizing и отрисовки.

use super::Element;

#[derive(Clone, Copy)]
pub struct SvgFacts {
    pub width: Option<f32>,
    pub height: Option<f32>,
    pub view_box: Option<(f32, f32)>,
}

impl SvgFacts {
    pub fn of(e: &Element) -> Self {
        let number = |name| {
            e.attr(name)
                .and_then(|v| v.trim().trim_end_matches("px").parse().ok())
        };
        Self {
            width: number("width"),
            height: number("height"),
            view_box: view_box_ratio(e),
        }
    }
}

/// Природное соотношение сторон, выраженное двумя сторонами viewport.
pub fn view_box_ratio(e: &Element) -> Option<(f32, f32)> {
    let [_, _, w, h] = view_box(e.attr("viewBox")?)?;
    Some((w, h))
}

/// Read exactly four SVG list numbers, using the rasterizer's tokenizer.
pub(crate) fn view_box(raw: &str) -> Option<[f32; 4]> {
    let mut list = svgtypes::NumberListParser::from(raw);
    let mut rect = [0.; 4];
    for value in &mut rect {
        *value = list.next()?.ok()? as f32;
    }
    (list.next().is_none() && rect.iter().all(|v| v.is_finite()) && rect[2] > 0. && rect[3] > 0.)
        .then_some(rect)
}
