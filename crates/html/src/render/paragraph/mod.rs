//! Абзац: строчные куски узла в элемент Paragraph, выравнивание атомов по строке.

use crate::layout::options::RenderOpts;
use crate::render::first_line_text;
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
use crate::style::values::value::Len;
use crate::text::text_box::normal_fraction;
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
    // Первая строка со своим стилем: где она кончается, известно только после
    // переноса, поэтому абзац собирается замером (см. `float::FirstLine`).
    if let Some(first) = inherited.reset_text_box.first_line.clone() {
        let mut base = inherited.clone();
        base.reset_text_box.first_line = None;
        let nodes_owned = nodes.to_vec();
        let opts_owned = opts.clone();
        let flow_text = edges::has_flow_text(nodes);
        let input = first_line_text::measure(nodes, inherited, &opts.cx, &mut |e, context| {
            if crate::layout::box_kind::out_of_flow(&e.style.used()) {
                return Some(crate::text::inline::Piece::Overlay(
                    gpui::Empty.into_any_element(),
                    Default::default(),
                ));
            }
            atom_piece::atom_piece(
                e,
                inherited,
                opts,
                flow_text,
                context,
                &atom_piece::AtomRuby::for_atom(e),
            )
        });
        if !crate::dom::whitespace::blank_text(input.first()) {
            let size = own_size(&base, opts);
            let line = base.numeric_line_px(opts.base_size()).unwrap_or_else(|| {
                crate::text::metrics::normal_px(
                    normal_fraction(&base, opts),
                    size,
                    opts.cx.text_fonts(),
                )
            });
            let normal_font = crate::text::inline::strut_font(
                &base,
                &opts.text,
                opts.cx.vcx(),
                opts.cx.layout().run_faces.active(),
            );
            let base_lh = base.inh.font.line_height;
            let for_build = first.clone();
            // Абзац соберётся при раскладке, вне цикла `blocks_flow`: флаги
            // среза строк (`InlineContext::trim_para`) едут с ним в `opts_owned`.
            let build: crate::layout::float::split_flow::Split =
                std::rc::Rc::new(move |at, width| {
                    let mut styled = base.clone();
                    styled.reset_text_box.first_line = Some(for_build.clone());
                    let mut para =
                        paragraph_pieces(&nodes_owned, &styled, &opts_owned, at, &for_build);
                    para = div().w(width).child(para).into_any_element();
                    para
                });
            // Мерить надо ТЕМ начертанием, каким строка и будет набрана:
            // жирная первая строка занимает больше места, и разрез по
            // обычному шрифту не помещался бы в неё целиком.
            let font = crate::text::inline::strut_font(
                &first,
                &opts.text,
                opts.cx.vcx(),
                opts.cx.layout().run_faces.active(),
            );
            let computed_base = match inherited.inh.font.font_size {
                Some(Len::Px(v)) => v,
                _ => opts.base_size(),
            };
            let measure_size = first.used_font(computed_base, opts.cx.vcx()).size_px;
            // Интерлиньяж первой строки: свой у `::first-line` или
            // унаследованный — числовой пересчитывается от её кегля.
            // The root inline inherits this strut, including a smaller height
            // (css-pseudo-4 §first-line-styling).
            let first_lh = match first.inh.font.line_height.or(base_lh) {
                Some(Len::Px(v)) => v,
                Some(Len::Pct(k)) | Some(Len::Em(k)) => first
                    .numeric_line_value_px(Some(Len::Pct(k)), computed_base)
                    .unwrap_or(line),
                _ => line * measure_size / size.max(1.0),
            };
            return crate::layout::float::split_flow::FirstLine::new(
                build,
                input,
                font,
                measure_size,
                line,
                (normal_font, size),
            )
            .first_height(first_lh)
            .hooked();
        }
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

/// Абзац с готовым разрезом первой строки: `at` — сколько байт в неё вошло.
fn paragraph_pieces(
    nodes: &[Node],
    inherited: &BoxStyle,
    opts: &RenderOpts,
    first_line_at: usize,
    first_line: &Computed,
) -> AnyElement {
    paragraph_pieces_routed(nodes, inherited, opts, first_line_at, first_line, None)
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
