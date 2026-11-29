//! Многоколоночная ветвь `element()`: из готовых мер детей `(Element, FlowMargins)` собирает
//! `ColumnStack` контейнера. Здесь число копий, высота заливки при `column-fill: auto`,
//! план `box-decoration-break: clone`, линейка или спецификация линеек промежутков для
//! `GapRulePainter`, щупы статической позиции внепоточных детей и их заместители после
//! стопки, слой содержащего блока `position: fixed` и флоаты соседями стопки.

use crate::dom::{Element, Node};
use crate::layout::build_contracts::Layer;
use crate::layout::fragment::FlowMargins;
use crate::layout::multicol::gap_rules::multicol_gap_rule_spec;
use crate::layout::options::RenderOpts;
use crate::style::computed::stacking::fixed_cb_layer_box;
use crate::style::computed::{BoxStyle, Computed};
use crate::style::values::value::Len;
use gpui::{AnyElement, ParentElement};
test_pub_mod! {
    pub(super) mod kids;
}
use kids::{column_kids, stack_children};
mod oof;
mod static_probes;
use oof::{column_stack_div, finish_column_stack};
pub(in crate::layout::multicol) use static_probes::insert_static_probes;
use static_probes::place_oof_statics;
mod spanner;
pub use spanner::{multicol_spanner_segments, row_bodies};
mod fixed_height;
use fixed_height::fixed_column_height;

#[allow(clippy::too_many_arguments)]
pub fn multicol_column_stack(
    d: gpui::Div,
    e: &Element,
    inherited: &Computed,
    merged: BoxStyle,
    opts: &RenderOpts,
    kids: Vec<(Element, FlowMargins)>,
    cols: u16,
    column_width: Option<Len>,
    used_gap: f32,
    row_gap: f32,
    col_axis: crate::layout::fragment::types::StackAxis,
    col_vert: bool,
    col_rl: bool,
    col_h: Option<f32>,
    (line_col_w, layout_col_w): (Option<f32>, Option<f32>),
    rows: Option<crate::layout::fragment::types::Rows>,
    nest_rows: Option<f32>,
    nest_phase: f32,
    nest_report: Option<crate::layout::fragment::token::space::sequence::NestReport>,
    source: Vec<Node>,
    direct_oof: Vec<Element>,
    oof_static: Vec<(usize, Element)>,
    nested_whole: std::cell::RefCell<Vec<u64>>,
    measured_kids: std::cell::RefCell<Vec<(u64, f32)>>,
) -> AnyElement {
    let fixed = fixed_column_height(
        &merged,
        &crate::layout::block::sizing::BoxDimensions::for_element(e, &merged),
        col_vert,
        col_h,
        nest_rows,
        &opts.cx.constraints,
    );
    let source = if !col_vert && rows.is_none() {
        source
    } else {
        Vec::new()
    };
    let (e, inherited, opts) = (e.clone(), inherited.clone(), opts.clone());
    let col_w = line_col_w.or(layout_col_w);
    // The container's content box: the containing block of its direct
    // positioned children (css-multicol-1 §2), wider than one column.
    let host_box = col_w.map(|w| {
        let cols = f32::from(cols.max(1));
        (w * cols + used_gap * (cols - 1.0), col_h.or(fixed))
    });
    crate::layout::positioned::containing_block::metrics::layout::defer(
        source,
        merged.clone(),
        col_w,
        host_box,
        opts,
        move |opts| {
            let (e, inherited, opts) = (&e, &inherited, &opts);
            // Копии под ряды внешнего фрагментаинера добавляет укладка по
            // измеренной протяжённости (`reserve_row_copies`).
            let copies = match rows {
                Some(_) => (cols as usize).saturating_add(1),
                None => cols.max(1) as usize,
            };
            let deferred = (line_col_w.is_none() && nest_rows.is_none())
                .then(|| {
                    super::deferred::Recipe::new(e, &merged, opts, cols, fixed, col_axis, rows)
                })
                .flatten();
            let (kid_parent, kid_starts, kid_par, kids) = if deferred.is_some() {
                (Vec::new(), Vec::new(), Vec::new(), Vec::new())
            } else {
                column_kids(kids, opts.cx.vcx().clearance_possible)
            };
            let prepared: Vec<_> = kids
                .iter()
                .map(|(c, _)| {
                    crate::layout::multicol::stack_child::prepare(c, opts, col_vert, col_rl)
                })
                .collect();
            // All column rules use the canonical gap painter, including vertical writing modes.
            let gap_spec = multicol_gap_rule_spec(e, &merged, opts, used_gap, row_gap);
            let gap_items = gap_spec
                .as_ref()
                .map(|_| crate::layout::multicol::gap_rules::GapItems::default());
            let fixed_layer = fixed_cb_layer_box(&merged).then(|| {
                crate::layout::positioned::layer_scope::LayerScope::fixed_only(
                    &opts.cx.position.state,
                    opts.cx.scroll.node.clone(),
                )
            });
            let children = if deferred.is_some() {
                Vec::new()
            } else {
                stack_children(
                    &merged,
                    opts,
                    cols,
                    col_vert,
                    col_rl,
                    (line_col_w, layout_col_w),
                    rows,
                    nested_whole,
                    measured_kids,
                    copies,
                    fixed,
                    kid_parent,
                    kid_par,
                    kids,
                    prepared,
                )
            };
            let (children, oof_spots) =
                place_oof_statics(&merged, opts, &oof_static, kid_starts, children);
            // Отложенная стопка собирает детей при известной ширине: её щупы
            // статической позиции ставятся туда же (`Recipe::statics`).
            if let Some(recipe) = &deferred {
                *recipe.statics.borrow_mut() = (oof_static.clone(), oof_spots.clone());
            }
            let painter = gap_items.clone().zip(gap_spec);
            let d = d.children(painter.map(|(b, s)| {
                opts.cx
                    .contracts
                    .build
                    .layer(Layer::gap_rules(b, s, &opts.cx))
            }));
            let mut d = column_stack_div(
                d,
                e,
                inherited,
                &merged,
                cols,
                column_width,
                used_gap,
                col_axis,
                col_vert,
                col_rl,
                rows,
                nest_rows,
                nest_phase,
                nest_report.clone(),
                fixed,
                &gap_items,
                children,
                opts,
                deferred,
            );
            if let Some(layer) = fixed_layer {
                d = d.children(layer.finish());
            }
            // Прямой OOF, чей поток ведёт исходная native-раскладка, рисует она
            // (`ColumnStack::prepaint_native`); заместитель его не повторяет.
            let native = oof::native_flows(opts, &merged, col_vert);
            for oof in direct_oof.iter().filter(|o| !native.contains(&o.node_id)) {
                d = d.child(opts.cx.contracts.build.element(oof, &merged, opts));
            }
            finish_column_stack(e, merged, opts, col_vert, &native, oof_static, oof_spots, d)
        },
    )
}
