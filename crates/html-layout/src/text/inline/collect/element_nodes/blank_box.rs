//! Пустая строчная коробка при сборе кусков: элемент без текста (или из одних схлопываемых
//! пробелов) с отступом, рамкой или фоном получает отдельный слой-наложение высотой в область
//! содержимого шрифта (CSS 2.1 §8.4, §10.8) — место в строке держат распорки, высоту строки
//! он не меняет. Возвращает признак «коробка пустая».

use crate::defaults::MEDIUM_FONT_SIZE_PX;
use crate::dom::{Element, Node};
use crate::style::computed::BoxStyle;
use crate::style::values::value::{Len, px_lossy_zero};
use crate::text::inline::*;
use gpui::Styled;

#[allow(clippy::too_many_arguments)]
pub(super) fn blank_box(
    e: &Element,
    merged: &BoxStyle,
    inherited: &BoxStyle,
    painted_bg: bool,
    lead: f32,
    trail: f32,
    out: &mut Vec<Piece>,
    cx: &crate::layout::cx::LayoutCx,
) -> bool {
    // ПУСТАЯ строчная коробка: прогона текста у неё нет, а
    // отступ, рамку и фон рисовать надо (§8.4). Распорка их не
    // красит (см. запись у `spacer_style`), поэтому коробка идёт
    // отдельным слоем — он места в строке не занимает (место
    // держат распорки) и высоту строки не меняет (§10.8: поля,
    // отступы и рамки строчного в неё не входят).
    // Из одних СХЛОПЫВАЕМЫХ пробелов — тоже пустая: пробелы
    // схлопнутся в соседний или срежутся у края строки (§4.1.1,
    // §4.1.3), а рамка без фона прогоном не рисуется
    // (`line-edge-white-space-collapse-001/002`: зелёная рамка
    // `<span>  </span>` пропадала).
    // Коробка с элементами внутри (атомы, `<br>`) не пустая, даже
    // без текста: слой нарисовал бы её одной строкой поверх
    // настоящих фрагментов (`border-radius-012`).
    let keep = merged.inh.text_flow.keep_spaces == Some(true);
    let edges = lead != 0.0 || trail != 0.0;
    // With edges the spacers already supply the inline's metrics. Only the
    // decision to paint a separate overlay may depend on the background.
    let blank = text_is_blank(e, keep, edges && painted_bg);
    if blank && edges {
        let px_of = px_lossy_zero;
        let size = merged.used_font(MEDIUM_FONT_SIZE_PX, cx.vcx()).size_px;
        let bs = e.style.used().borders();
        let padding = e.style.used().reset_box_layout.padding;
        let flat = physical_sides::project(
            inherited,
            [
                px_of(padding.top) + px_of(bs.top),
                px_of(padding.right) + px_of(bs.right),
                px_of(padding.bottom) + px_of(bs.bottom),
                px_of(padding.left) + px_of(bs.left),
            ],
        );
        let top = flat[0];
        // Высота области содержимого — подъём плюс спуск шрифта, как
        // у полосы непустого куска (`run_background_quad`); кегль
        // вместо неё оставлял под пустой коробкой светлую черту
        // рядом с полосой соседа (`word-spacing-characters-001`).
        let family = merged.inh.font.font_family.clone().unwrap_or_else(|| {
            if merged.inh.font.monospace == Some(true) {
                crate::text::metrics::mono_family_for(
                    merged.inh.text_flow.lang.as_deref(),
                    cx.vcx(),
                )
                .to_string()
            } else {
                String::new()
            }
        });
        let (asc, desc, _) =
            crate::text::metrics::vmetrics_px(&family, size, cx.text_fonts(), cx.vcx());
        let content = if asc + desc > 0.0 { asc + desc } else { size };
        let line = merged
            .numeric_line_px(MEDIUM_FONT_SIZE_PX)
            .unwrap_or_else(|| {
                crate::text::metrics::normal_px(
                    crate::text::metrics::normal_line(&family, cx.text_fonts(), cx.vcx()),
                    size,
                    cx.text_fonts(),
                )
            });
        // Коробка стоит на области содержимого: она в середине
        // строки, а полулидинг делит остаток поровну (§10.8).
        let dy = ((line - content) / 2.0 - top).max(-line);
        let mut copy = e.clone();
        let style = copy.style.used_mut();
        style.reset_box_layout.width = Some(Len::Px(0.0));
        style.reset_box_layout.height = Some(Len::Px(content));
        style.reset_box_layout.margin = Default::default();
        style.reset_positioned.position = None;
        style.reset_box_layout.display = None;
        // Размер коробки читается из СЛИТОГО стиля: без этого
        // заданные выше ширина и высота терялись, и коробка
        // выходила нулевой высоты — рамка `border-left` и фон
        // под отступом не рисовались вовсе.
        let mut sized = merged.clone();
        sized.reset_box_layout.width = copy.style.used().reset_box_layout.width;
        sized.reset_box_layout.height = copy.style.used().reset_box_layout.height;
        sized.reset_box_layout.margin = Default::default();
        sized.reset_positioned.position = None;
        physical_sides::project_box(inherited, copy.style.used_mut());
        physical_sides::project_box(inherited, &mut sized);
        sized.project_border_paint(physical_sides::project(inherited, [0, 1, 2, 3]));
        let boxel = cx
            .contracts
            .build
            .styled_box(&copy, &sized, cx)
            .absolute()
            .top(gpui::px(dy));
        out.push(Piece::Overlay(
            boxel.into_any_element(),
            OverlayAt::default(),
        ));
    }
    blank
}

/// The prepared snapshot answers without building lines or walking descendants.
/// For a synthetic list the direct children suffice: an element inside
/// at once excludes an empty box, its subtree is not needed here.
fn text_is_blank(e: &Element, keep_spaces: bool, painted_bg: bool) -> bool {
    let text = e.children.box_summary().map_or_else(
        || {
            e.children
                .iter()
                .fold(crate::dom::BoxTextFacts::default(), |facts, node| {
                    facts
                        | match node {
                            Node::Text(text) => crate::dom::BoxTextFacts::text(text),
                            Node::Element(_) => crate::dom::BoxTextFacts {
                                elements: true,
                                ..Default::default()
                            },
                        }
                })
        },
        |summary| summary.text,
    );
    !text.elements && (!text.nonempty || (!keep_spaces && !painted_bg && !text.significant))
}

/// CSS 2.1 section 10.8. Keep an inline's own metrics if its contents
/// collapse away. The closing boundary removes this provisional spacer
/// when the inline owns a surviving separator.
pub(super) fn metric(
    out: &mut Vec<Piece>,
    from: usize,
    merged: &BoxStyle,
    inherited: &BoxStyle,
) -> Option<usize> {
    if !empty_inline::different_metrics(merged, inherited) {
        return None;
    }
    let offset = out.len() - from;
    out.push(Piece::Text {
        text: SPACER.into(),
        style: spacer_style(merged, 0.0),
    });
    Some(offset)
}

#[cfg(test)]
mod tests;
