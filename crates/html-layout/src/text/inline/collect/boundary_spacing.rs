//! Межбуквенный интервал на границе элементов при сборе кусков (css-text-3 §8.2): зазор между
//! последним знаком элемента и следующим знаком принадлежит самому внутреннему элементу,
//! содержащему границу, — величина ставится на последний значащий кусок
//! (`letter_spacing_after`), распорки пропускаются; за строчной коробкой, ушедшей в раскладку,
//! зазор предка держит отдельная распорка.

use crate::defaults::MEDIUM_FONT_SIZE_PX;
use crate::dom::Element;
use crate::style::computed::Computed;
use crate::style::values::value::Len;
use crate::text::inline::*;

/// Зазор предка за строчной коробкой, ушедшей в раскладку (см. `collect`).
/// Только НЕатомарный строчный элемент без замещения: у атома и картинки
/// межбуквенного интервала по краям Blink не ставит (интервал живёт в наборе
/// текста, `shape_result.cc` `ApplySpacing`).
pub(super) fn boundary_gap_after_box(
    e: &Element,
    inherited: &Computed,
    vcx: crate::values::ValueCx<'_>,
) -> Option<f32> {
    let inline_level = e.style.used().reset_box_layout.display.is_none()
        || e.style.used().reset_context.inline_display == Some(true);
    let replaced = matches!(
        e.tag.as_str(),
        "img"
            | "svg"
            | "canvas"
            | "video"
            | "embed"
            | "object"
            | "iframe"
            | "input"
            | "button"
            | "select"
            | "textarea"
    );
    if !inline_level || replaced || e.style.used().reset_text_box.ruby_role.is_some() {
        return None;
    }
    let size = match inherited.inh.font.font_size {
        Some(Len::Px(v)) => v,
        _ => MEDIUM_FONT_SIZE_PX,
    };
    let gap = crate::text::metrics::spacing_px(
        inherited.inh.text_flow.letter_spacing,
        &inherited.inh.font.font_family.clone().unwrap_or_default(),
        size,
        vcx,
    );
    (gap != 0.0).then_some(gap)
}

/// Зазор на границе элементов — на последний ЗНАЧАЩИЙ кусок набора.
///
/// Распорка строчной коробки пропускается: в её трекинге лежит поле коробки, а
/// не межбуквенный интервал, и перебивать его нельзя.
fn last_text(pieces: &mut [Piece]) -> Option<&mut BoxStyle> {
    pieces.iter_mut().rev().find_map(|p| match p {
        Piece::Text { text, style }
            if !style.is_spacer && text.chars().any(|c| !bidi_format(c)) =>
        {
            Some(style)
        }
        _ => None,
    })
}

pub(in crate::text::inline) fn set_boundary_spacing(pieces: &mut [Piece], spacing: Option<Len>) {
    let last = last_text(pieces);
    if let Some(style) = last
        && style.reset_text_box.letter_spacing_after != spacing
    {
        style.reset_text_box.letter_spacing_after = spacing;
    }
}

/// Зазор на границе элемента со следующим знаком РОДИТЕЛЯ: величина — у
/// родителя, самого внутреннего элемента, содержащего эту границу
/// (css-text-3 §8.2). `normal` у родителя — тоже величина (ноль): без неё
/// последний знак `<span>` с трекингом сохранял СВОЙ зазор на границе
/// (`letter-spacing-nesting-001/002`).
pub(super) fn set_parent_boundary_spacing(pieces: &mut [Piece], parent: Option<Len>) {
    let last = last_text(pieces);
    if let Some(style) = last {
        let after = match parent {
            Some(len) => Some(len),
            None if style.inh.text_flow.letter_spacing.is_some() => Some(Len::Px(0.0)),
            None => None,
        };
        if style.reset_text_box.letter_spacing_after != after {
            style.reset_text_box.letter_spacing_after = after;
        }
    }
}

/// Children are collected into separate vectors. Record their inline edges
/// in closing order and resolve them only once collapsed runs are known.
#[derive(Default)]
pub(in crate::text::inline) struct Edges(Vec<Edge>);

struct Edge {
    range: std::ops::Range<usize>,
    spacing: Option<Len>,
    metric: Option<usize>,
}

impl Edges {
    pub(super) fn start(&self) -> usize {
        self.0.len()
    }

    /// A containing block or anchor can add a pair of overlay markers.
    pub(super) fn append(&mut self, start: usize, offset: usize) {
        if offset != 0 {
            for Edge { range, .. } in &mut self.0[start..] {
                range.start += offset;
                range.end += offset;
            }
        }
    }

    pub(super) fn close(
        &mut self,
        range: std::ops::Range<usize>,
        spacing: Option<Len>,
        metric: Option<usize>,
    ) {
        if !range.is_empty() {
            self.0.push(Edge {
                range,
                spacing,
                metric,
            });
        }
    }

    pub(super) fn apply(&self, pieces: &mut Vec<Piece>) {
        for edge in &self.0 {
            let group = &mut pieces[edge.range.clone()];
            // A surviving space carries the inline metrics itself. Keep the
            // placeholder only for an inline that really lost all its text.
            if let Some(at) = edge.metric
                && let Some(style) = last_text(group)
            {
                style.metrics_if_trimmed = true;
                if let Piece::Text { text, .. } = &mut group[at] {
                    text.clear();
                }
            }
            set_parent_boundary_spacing(group, edge.spacing);
        }
        set_boundary_spacing(pieces, None);
        pieces.retain(|piece| {
            !matches!(piece,Piece::Text{text,style}
            if text.is_empty() && style.reset_context.spacer_edge.is_none())
        });
    }
}
