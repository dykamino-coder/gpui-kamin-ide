//! Реализация в render контракта раскладки по сборке дочерних элементов.

use crate::hooks::IntoHooked;
use crate::layout::build_contracts::{
    BoxBuild, BuildContract, ChildBuild, Effect, EffectBuild, EmbedRequest, Embedded, FlowBuild,
    GridPlacement, Layer, Styling,
};
use crate::layout::cx::LayoutCx;
use crate::paint::apply;
use crate::paint::box_tree::{content_wrapper, styled::styled_div_with_dimensions};
use crate::paint::decorations::outline_phase;
use crate::paint::effects::{grouped, transform, underlay::Underlay};
use crate::paint::gap_rules::painter::GapRulePainter;
use crate::paint::stacking;
use crate::paint::table::{self, CellBgPainter, CellsClipped, EdgePainter};
use crate::render::{blocks::blocks, element::element, paragraph::paragraph};
use crate::style::computed::BoxStyle;
use gpui::AnyElement;

/// The render orchestrator's operations of the layout build contract, bound
/// into every layout context kamin-html builds with ([`bind`]).
pub(crate) static CHILD_BUILD: ChildBuild = ChildBuild::new(
    FlowBuild::new(
        blocks,
        |stk, nodes, inherited, opts| {
            Box::pin(crate::render::blocks::blocks_stack(
                stk, nodes, inherited, opts,
            ))
        },
        paragraph,
        crate::render::generic_box::child_probes,
        crate::render::first_line_descendants::route,
    ),
    element,
    |stk, e, inherited, opts| {
        Box::pin(crate::render::element::element_stack(
            stk, e, inherited, opts,
        ))
    },
    BoxBuild::new(
        styled_div_with_dimensions,
        styled_div,
        content_sized,
        content_wrapper::for_element,
        apply::self_align,
    ),
    crate::paint::replaced::image::image_with,
    crate::paint::controls::element,
    crate::svg::element_with_html,
    EffectBuild::new(
        effects,
        crate::paint::effects::grouped::paint_group,
        crate::paint::effects::mask::collect_mask_defs,
        |owner, window, cx, body| outline_phase::flow(Some(owner), window, cx, body),
    ),
    layer,
    embed,
);

/// The render contract, bound to these operations.
pub(crate) const BUILD: BuildContract = BuildContract::bound(&CHILD_BUILD);

/// Binds the render contract into `cx` (a context made by `Default`).
pub(crate) fn bind(cx: &mut LayoutCx) {
    cx.contracts.build = BUILD;
}

fn styled_div(styling: Styling<'_>, cx: &LayoutCx) -> gpui::Div {
    let vcx = cx.vcx();
    match styling {
        Styling::Box(style) => apply::apply(gpui::div(), style, vcx),
        Styling::Text(style) => apply::apply_text(
            gpui::div(),
            style,
            style.tree.text_shadow_ink.or(style.ink()),
            true,
            vcx,
        ),
        Styling::Margins(margins) => apply::margins(gpui::div(), margins, vcx),
    }
}

fn content_sized(
    el: AnyElement,
    style: &BoxStyle,
    item_style: &BoxStyle,
    placement: GridPlacement,
    cx: &LayoutCx,
) -> AnyElement {
    content_wrapper::content_sized(el, style, item_style, placement, cx.vcx())
}

fn effects(child: AnyElement, effect: Effect<'_>) -> AnyElement {
    match effect {
        Effect::OutlineScope(owner) => outline_phase::scope(child, Some(owner)),
        Effect::OutlineFlow(owner) => outline_phase::flow_phase(child, Some(owner)),
        Effect::Group { style, frame } => grouped::grouped(child, &BoxStyle::shared(style), frame),
        Effect::GroupReplaced { style, frame } => {
            grouped::grouped_replaced(child, &BoxStyle::shared(style), frame)
        }
        Effect::Transform {
            style,
            parent,
            ref_box,
            frame,
        } => transform::transformed_with(child, style, parent, ref_box, frame),
        Effect::Underlay => Underlay::new(child).hooked(),
        Effect::PaintLast(key) => stacking::paint_last(child, key),
        Effect::Lifted(level) => stacking::lifted(child, level),
    }
}

fn layer(layer: Layer<'_>) -> AnyElement {
    match layer {
        Layer::DeferredPositioned(publication) => {
            crate::paint::positioned::deferred_source(publication)
        }
        Layer::CellBand { rects, style, vcx } => {
            table::layer(CellsClipped::new(rects, *style, vcx))
        }
        Layer::CellBackgrounds(bgs) => table::layer(CellBgPainter::new(bgs)),
        Layer::CollapsedEdges { edges, owner } => table::layer(EdgePainter::new(edges, owner)),
        Layer::GapRules { items, spec, owner } => {
            crate::hooks::PaintOnly(GapRulePainter::new(items, *spec, owner)).hooked()
        }
    }
}

/// The nested document of `request`, parsed by the document pipeline.
fn embed(request: EmbedRequest<'_>) -> Result<Embedded, crate::dom::outcome::DocumentFailure> {
    crate::document::parse_embedded_sized(
        request.html,
        request.theme_css,
        request.viewport,
        request.print,
        request.responsive,
        request.scrolling,
        request.scheme,
        request.fonts,
        request.parent,
    )
}

/// A host layout context with the render contract bound, for tests that build
/// layout directly instead of through an entry point.
#[cfg(test)]
pub(crate) fn bound_cx() -> LayoutCx {
    let mut cx = LayoutCx::default();
    bind(&mut cx);
    cx
}
