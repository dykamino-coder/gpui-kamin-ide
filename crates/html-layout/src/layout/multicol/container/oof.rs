//! Div стопки колонок и его завершение.

use crate::dom::{Element, Node};
use crate::hooks::IntoHooked;
use crate::layout::block::sizing::BoxDimensions;
use crate::layout::multicol::spanner::{intrinsic_inline_size, spanner_box};
use crate::layout::options::RenderOpts;
use crate::style::computed::{BoxStyle, Computed};
use crate::style::values::value::Len;
use gpui::{AnyElement, IntoElement, ParentElement, Styled};

#[allow(clippy::too_many_arguments)]
pub(super) fn column_stack_div(
    d: gpui::Div,
    e: &Element,
    inherited: &Computed,
    merged: &Computed,
    cols: u16,
    column_width: Option<Len>,
    used_gap: f32,
    col_axis: crate::layout::fragment::types::StackAxis,
    col_vert: bool,
    col_rl: bool,
    rows: Option<crate::layout::fragment::types::Rows>,
    nest_rows: Option<f32>,
    nest_phase: f32,
    nest_report: Option<crate::layout::fragment::token::space::sequence::NestReport>,
    fixed: Option<f32>,
    gap_items: &Option<crate::layout::multicol::gap_rules::GapItems>,
    children: Vec<crate::layout::fragment::types::StackChild>,
    opts: &RenderOpts,
    deferred: Option<std::rc::Rc<super::super::deferred::Recipe>>,
) -> gpui::Div {
    // OOF других рядов между спаннерами продолжается там, в исходных координатах CB.
    let geometry = opts.cx.position.geometry.as_ref().map(|geometry| {
        let mut selected = (**geometry).clone();
        selected.flows.retain(|source| {
            crate::layout::fragment::flow::box_children::children(&e.children)
                .any(|node| matches!(node, Node::Element(child) if child.node_id == if source.owner == 0 { source.id } else { source.owner }))
        });
        std::rc::Rc::new(selected)
    });
    let d = if col_vert {
        let d = d.flex();
        if col_rl {
            d.flex_row_reverse()
        } else {
            d.flex_row()
        }
    } else {
        d
    };
    d.child(
        crate::layout::multicol::column_stack::ColumnStack::new(
            children,
            cols as usize,
            used_gap,
            fixed,
            rows,
            gap_items.clone(),
            intrinsic_inline_size(&e.style.used(), inherited).then_some({
                crate::layout::fragment::types::Intrinsic(match column_width {
                    Some(Len::Px(w)) if w > 0.0 => Some(w),
                    _ => None,
                })
            }),
            opts.cx.deferred.paint.clone(),
        )
        .with_publication(opts)
        .with_deferred(deferred)
        .with_replay(
            opts.frag.paged.is_none()
                && crate::layout::multicol::stack_child::replay::table_free(e),
        )
        .with_discard(
            rows.is_none_or(|r| r.cap)
                && e.style.used().reset_fragmentation.clamp_discard == Some(true),
        )
        .with_nest_report(nest_report)
        .with_lead_report(opts.frag.watch.clone().map(|w| (w, e.node_id)))
        .with_row_extent(if nest_rows.is_some() {
            crate::layout::multicol::measure::RowExtent::Content
        } else {
            crate::layout::multicol::measure::RowExtent::ColumnHeight
        })
        .with_oof(geometry, merged.wm())
        .with_static_coordinates(crate::layout::fragment::static_coordinates::needed(e))
        .with_axis(col_axis)
        .with_fill_shrink(
            fixed.is_some()
                && rows.is_none()
                && nest_rows.is_none()
                && !col_vert
                && e.style.used().reset_fragmentation.column_height.is_none()
                && matches!(
                    e.style.used().reset_box_layout.height,
                    None | Some(Len::Auto)
                ),
        )
        .with_row_phase(if nest_rows.is_some() { nest_phase } else { 0.0 })
        .with_row_limit(
            nest_rows.and_then(|_| {
                super::fixed_height::box_block_limit(merged, e, &opts.cx.constraints)
            }),
        )
        // Линейки последней линии — до блочного конца содержимого коробки заданного размера
        // (Blink `PaintColumnRules`), без спаннеров и рядов (`multicol-rule-nested-balancing-001`).
        .with_rule_stretch(
            match if col_vert {
                merged.reset_box_layout.width
            } else {
                merged.reset_box_layout.height
            } {
                Some(Len::Px(h))
                    if h > 0.0
                        && nest_rows.is_none()
                        && !BoxDimensions::for_element(e, &e.style.used()).border_box
                        && !e
                            .children
                            .iter()
                            .any(|n| matches!(n, Node::Element(c) if spanner_box(c))) =>
                {
                    Some(h)
                }
                _ => None,
            },
        )
        .into_hooked(),
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn finish_column_stack(
    e: &Element,
    merged: BoxStyle,
    opts: &RenderOpts,
    col_vert: bool,
    native: &[u64],
    oof_static: Vec<(usize, Element)>,
    oof_spots: Vec<std::rc::Rc<std::cell::Cell<crate::layout::positioned::containing_block::Spot>>>,
    mut d: gpui::Div,
) -> AnyElement {
    let cb_h: Option<f32> = (e.style.used().reset_positioned.position.is_some()
        && e.style.used().reset_positioned.position
            != Some(crate::style::computed::Position::Static)
        && !col_vert)
        .then(|| {
            let px = |l: Option<Len>| match l {
                None => Some(0.0),
                Some(Len::Px(v)) => Some(v),
                _ => None,
            };
            let b = e.style.used().borders();
            let pad = px(e.style.used().reset_box_layout.padding.top)?
                + px(e.style.used().reset_box_layout.padding.bottom)?;
            let bor = px(b.top)? + px(b.bottom)?;
            match e.style.used().reset_box_layout.height {
                Some(Len::Px(h)) if BoxDimensions::for_element(e, &e.style.used()).border_box => {
                    Some((h - bor).max(pad))
                }
                Some(Len::Px(h)) => Some(h.max(0.0) + pad),
                _ => None,
            }
        })
        .flatten();
    for (i, (_, oof)) in oof_static.iter().enumerate() {
        if native.contains(&oof.node_id) {
            continue;
        }
        let mut oof = oof.clone();
        if let Some(ch) = cb_h
            && oof.style.used().reset_positioned.position
                == Some(crate::style::computed::Position::Absolute)
        {
            let style = &mut *oof.style.used_mut();
            for style_field_index in 0..3 {
                let l = match style_field_index {
                    0 => &mut style.reset_box_layout.height,
                    1 => &mut style.reset_box_layout.min_height,
                    _ => &mut style.reset_box_layout.max_height,
                };
                if let Some(Len::Pct(k)) = *l {
                    *l = Some(Len::Px(k * ch));
                }
            }
        }
        d = d.child(crate::layout::positioned::containing_block::spot_place(
            oof_spots[i].clone(),
            opts.cx.contracts.build.element(&oof, &merged, opts),
        ));
    }
    d.into_any_element()
}

/// Прямые OOF хоста, которые рисует исходная native-раскладка его колонок.
pub(super) fn native_flows(opts: &RenderOpts, merged: &BoxStyle, col_vert: bool) -> Vec<u64> {
    // A cached native source belongs to its construction pass. It cannot
    // provide named outputs for this pass; build the positioned child here.
    if gpui::document_layout_naming() {
        return Vec::new();
    }
    opts.cx
        .position
        .geometry
        .as_ref()
        .filter(|g| g.native_along(col_vert).is_some() && g.host == merged.self_node)
        .map(|g| {
            g.flows
                .iter()
                .filter(|s| s.owner == 0 && s.native)
                .map(|s| s.id)
                .collect()
        })
        .unwrap_or_default()
}
