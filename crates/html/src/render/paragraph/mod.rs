//! Абзац: строчные куски узла в элемент Paragraph, выравнивание атомов по строке.

use crate::layout::options::RenderOpts;
use crate::render::paragraph::route::{NativeRequest, paragraph_pieces_routed};
mod vertical;
pub(super) use vertical::vertical_paragraph;

mod alignment;
mod cursor;

mod first_line_box;
mod metrics;

mod edges;
pub(super) use edges::own_size;

use crate::dom::Node;
use crate::hooks::IntoHooked;
use crate::style::computed::{BoxStyle, Computed};
use gpui::{AnyElement, IntoElement, ParentElement, Styled, div};

pub(crate) mod atom_piece;
pub(crate) mod route;

pub(crate) fn paragraph(nodes: &[Node], inherited: &BoxStyle, opts: &RenderOpts) -> AnyElement {
    paragraph_routed(nodes, inherited, opts, None)
}

fn paragraph_routed(
    nodes: &[Node],
    inherited: &BoxStyle,
    opts: &RenderOpts,
    native_request: Option<&NativeRequest<'_>>,
) -> AnyElement {
    // Vertical paragraphs choose the physical text route after inline collection.
    if inherited.wm().vertical() {
        return vertical_paragraph(nodes, inherited, opts, native_request);
    }
    if let Some(first) = inherited.reset_text_box.first_line.clone() {
        let block = inherited.clone();
        let nodes = nodes.to_vec();
        let opts = opts.clone();
        return crate::layout::float::split_flow::FirstLine(std::rc::Rc::new(
            move |at, width, report| {
                let built = std::cell::Cell::new(false);
                let request = NativeRequest {
                    style: &block,
                    built: &built,
                    first_line: Some(report),
                };
                let para =
                    paragraph_pieces_routed(&nodes, &block, &opts, at, &first, Some(&request));
                div().w(width).child(para).into_any_element()
            },
        ))
        .hooked();
    }
    paragraph_pieces_routed(
        nodes,
        inherited,
        opts,
        0,
        opts.cx.vcx().doc.initial_style_ref(),
        native_request,
    )
}

/// Параметры маршрута и набора абзаца; строка слогораздела остаётся за стилем.
pub(super) struct ParagraphStyle<'a> {
    hug_claim: bool,
    lines_reversed: Option<bool>,
    text_fit: Option<crate::style::computed::TextFit>,
    hyphen_char: &'a Option<String>,
}

pub(super) fn paragraph_style(c: &Computed) -> ParagraphStyle<'_> {
    ParagraphStyle {
        hug_claim: c.reset_context.hug_claim,
        lines_reversed: c.reset_context.lines_reversed,
        text_fit: c.inh.text_flow.text_fit.flatten(),
        hyphen_char: &c.inh.text_flow.hyphen_char,
    }
}
