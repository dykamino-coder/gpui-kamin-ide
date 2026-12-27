//! Абсолютный замещаемый атом: держатель, слой ICB и статическое место.

use super::inline_abs_paint_last;
use crate::dom::Element;
use crate::layout::atom::control::control_atom;
use crate::layout::build_contracts::{Effect, SvgContent};
use crate::layout::options::RenderOpts;
use crate::layout::positioned::predicates::edge_set;
use crate::layout::replaced::{inline_replaced_position, replaced_content};
use crate::style::computed::BoxStyle;
use crate::style::values::value::Len;
use crate::text::text_box::line_height_px;
use gpui::{AnyElement, IntoElement, ParentElement, Styled, div};

pub(super) fn replaced_abs_atom(
    inherited: &BoxStyle,
    e: &Element,
    opts: &RenderOpts,
    merged: &BoxStyle,
    inline_cb: bool,
    stretched: bool,
) -> Option<AnyElement> {
    // A form control is its own holder: it takes the position and insets of the
    // merged style and paints its own border, which a `styled_box` would repeat.
    let holder = control_atom(e, merged, inherited, opts)
        .unwrap_or_else(|| replaced_holder(e, opts, merged));
    place_holder(inherited, e, opts, merged, inline_cb, stretched, holder)
}

fn replaced_holder(e: &Element, opts: &RenderOpts, merged: &BoxStyle) -> AnyElement {
    let frame = opts.cx.frame();
    let mut copy = e.clone();
    copy.style.used_mut().inh.ui.image_orient_none = merged.inh.ui.image_orient_none;
    copy.style.used_mut().reset_positioned.position = None;
    copy.style.used_mut().reset_box_layout.margin = Default::default();
    if matches!(copy.style.used().reset_box_layout.width, Some(Len::Pct(_))) {
        copy.style.used_mut().reset_box_layout.width = Some(Len::Pct(1.0));
    }
    if matches!(copy.style.used().reset_box_layout.height, Some(Len::Pct(_))) {
        copy.style.used_mut().reset_box_layout.height = Some(Len::Pct(1.0));
    }
    let built = if e.tag == "svg" {
        opts.cx
            .contracts
            .build
            .svg(SvgContent::replaced(&copy), opts)
            .unwrap_or_else(|| opts.cx.contracts.build.replaced(&copy, None, &opts.cx))
    } else if replaced_content::default_iframe(e) {
        // The holder owns the CSS box; empty content paints no second border.
        div().w_0().h_0().flex_shrink_0().into_any_element()
    } else {
        opts.cx.contracts.build.replaced(&copy, None, &opts.cx)
    };
    let holder = opts
        .cx
        .contracts
        .build
        .styled_box(e, merged, &opts.cx)
        .child(built)
        .into_any_element();
    // Shape the CSS box before moving it into a deferred positioned layer.
    if merged.corner_shaped() {
        opts.cx.contracts.build.effects(
            holder,
            Effect::GroupReplaced {
                style: merged.into(),
                frame,
            },
        )
    } else {
        holder
    }
}

fn place_holder(
    inherited: &BoxStyle,
    e: &Element,
    opts: &RenderOpts,
    merged: &BoxStyle,
    inline_cb: bool,
    stretched: bool,
    holder: AnyElement,
) -> Option<AnyElement> {
    let holder = crate::layout::positioned::anchor::place::place_in_context(
        holder, merged, inherited, &opts.cx,
    );
    if crate::layout::positioned::anchor::trials::inline::is_root(e, opts) {
        return Some(holder);
    }
    let x_set = edge_set(e.style.used().reset_positioned.inset.left)
        || edge_set(e.style.used().reset_positioned.inset.right);
    let y_set = edge_set(e.style.used().reset_positioned.inset.top)
        || edge_set(e.style.used().reset_positioned.inset.bottom);
    // Stacking affects the paint wrapper only. Choose the containing block
    // for every stack level, keeping a line probe for each automatic axis.
    let below = e
        .style
        .used()
        .reset_positioned
        .z_index
        .is_some_and(|z| z < 0);
    let holder = if below && !crate::style::computed::stacking::nested_context(inherited) {
        opts.cx.contracts.build.effects(holder, Effect::Underlay)
    } else if !(x_set && y_set) {
        inline_abs_paint_last(e, holder, &opts.cx)
    } else {
        holder
    };
    if inline_cb {
        return Some(holder);
    }
    let spot: crate::layout::positioned::containing_block::SpotCell = Default::default();
    spot.set(crate::layout::positioned::containing_block::Spot {
        // A row atom carries the probe itself. An overlay carries its
        // offset on OverlayAt, where the paragraph measures it.
        lifted_margin: if !y_set && !crate::layout::box_kind::native_control(&e.tag) {
            e.marks.lifted_margin
        } else {
            0.
        },
        fixed_axes: (x_set, y_set),
        line_thickness: line_height_px(inherited, opts),
        rtl: inherited.wm().rtl(),
        vertical: inherited.wm().vertical(),
        vertical_rl: inherited.wm().block_rl(),
        own_vertical: e.style.cascaded().wm().vertical(),
        replaced: !crate::layout::box_kind::native_control(&e.tag),
        ..Default::default()
    });
    let probe = (!(x_set && y_set)).then(|| {
        crate::layout::positioned::containing_block::spot_probe(
            spot.clone(),
            false,
            opts.cx.position.line_box.clone(),
            &opts.cx,
        )
    });
    let kept = inline_replaced_position::push(
        spot,
        holder,
        &e.style.used(),
        inherited,
        &opts.cx.position.state,
    );
    let hole = || div().w_0().h_0().flex_shrink_0();
    Some(match (probe, kept) {
        (Some(probe), None) => probe,
        (None, None) => hole().into_any_element(),
        (None, Some(holder)) if stretched => holder,
        (probe, Some(holder)) => {
            let mut wrapper = hole();
            if probe.is_some() {
                wrapper = wrapper.relative();
                wrapper.style().align_self = Some(gpui::AlignItems::FlexStart);
            }
            wrapper.child(holder).into_any_element()
        }
    })
}
