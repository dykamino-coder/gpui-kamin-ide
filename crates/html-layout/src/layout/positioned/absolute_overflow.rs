//! Безопасное самовыравнивание абсолюта в flex-контейнере (css-align-3 §auto-safety-position):
//! `align-self: safe …` откладывается до `prepaint`, когда известны и статическая
//! прямоугольная область flex-родителя (щуп-канвас `probe`), и исходный содержащий блок,
//! и коробка сдвигается по их объединению (`SafePlace` поверх `absolute_overflow_math`).

use crate::hooks::{IntoHooked, Wrap};
use crate::layout::build_contracts::ChildBuild;
use crate::layout::positioned::absolute_overflow_math::{Span, place};
use crate::layout::positioned::containing_block::Positioning;
use crate::style::computed::{Align, BoxStyle, Display, FlexDir, Position};
use crate::style::values::value::Len;
use crate::values::ValueCx;
use gpui::{AnyElement, App, Bounds, Pixels, Window, point, px};
use std::rc::Rc;

/// Probe of a flex container's content box; it records into the build
/// pass's `Positioning`, where the child's `Plan` reads it.
pub fn probe(
    style: &BoxStyle,
    positioning: &Rc<Positioning>,
    vcx: ValueCx<'_>,
) -> Option<AnyElement> {
    let display = style.reset_box_layout.display;
    if !matches!(display, Some(Display::Flex | Display::InlineFlex)) || style.self_node == 0 {
        return None;
    }
    let id = style.self_node;
    let padding = style.reset_box_layout.padding;
    let sink = positioning.flex_content.clone();
    let values = vcx.keep();
    Some(sink.record_with(move |g, _| {
        let bounds = g.bounds;
        let vcx = values.vcx();
        let side = |length: Option<Len>| px(used_px(length, f32::from(bounds.size.width), vcx));
        let left = side(padding.left);
        let top = side(padding.top);
        let content = Bounds::new(
            bounds.origin + point(left, top),
            gpui::size(
                (bounds.size.width - left - side(padding.right)).max(px(0.0)),
                (bounds.size.height - top - side(padding.bottom)).max(px(0.0)),
            ),
        );
        (id, content)
    }))
}

pub struct Plan {
    flex: u64,
    /// The build pass the flex parent's probe records into.
    positioning: Rc<Positioning>,
    cb: u64,
    horizontal: bool,
    from_end: bool,
    align: Align,
    margin: [Option<Len>; 2],
}
impl Plan {
    pub fn new(own: &BoxStyle, parent: &BoxStyle, positioning: &Rc<Positioning>) -> Option<Self> {
        if own.reset_positioned.position != Some(Position::Absolute)
            || !matches!(
                parent.reset_box_layout.display,
                Some(Display::Flex | Display::InlineFlex)
            )
            || parent.self_node == 0
            || own.cb_node == parent.self_node
            || own.reset_positioned.position_area.is_some()
        {
            return None;
        }
        // A flex container that is itself the original CB already supplies
        // both bounds to native layout; deferred union placement is unnecessary.
        let flex = &own.reset_flex;
        let safe = if flex.align_self.is_some() {
            flex.align_self_safe
        } else {
            parent.reset_flex.align_items_safe
        };
        let align = flex.align_self.or(parent.reset_flex.align_items)?;
        if !safe || !matches!(align, Align::Center | Align::End | Align::Start) {
            return None;
        }
        // Percentage padding requires the parent's actual used box edges;
        // its own width is not necessarily the percentage resolution basis.
        if [
            parent.reset_box_layout.padding.top,
            parent.reset_box_layout.padding.right,
            parent.reset_box_layout.padding.bottom,
            parent.reset_box_layout.padding.left,
        ]
        .into_iter()
        .any(|v| !matches!(v, None | Some(Len::Px(_))))
        {
            return None;
        }
        let column = matches!(
            parent.reset_flex.flex_dir,
            Some(FlexDir::Col | FlexDir::ColReverse)
        );
        let vertical = parent.wm().vertical();
        let horizontal = column != vertical;
        let inset = own.reset_positioned.inset;
        let margin = own.reset_box_layout.margin;
        let (inset, margin) = if horizontal {
            ([inset.left, inset.right], [margin.left, margin.right])
        } else {
            ([inset.top, inset.bottom], [margin.top, margin.bottom])
        };
        if inset
            .into_iter()
            .any(|v| !matches!(v, None | Some(Len::Auto)))
            || margin.contains(&Some(Len::Auto))
        {
            return None;
        }
        let from_end = if column {
            parent.wm().rtl()
        } else {
            vertical && parent.wm().block_rl()
        };
        Some(Self {
            flex: parent.self_node,
            positioning: positioning.clone(),
            cb: own.cb_node,
            horizontal,
            from_end,
            align,
            margin,
        })
    }
    pub fn prepare(&self, style: &mut gpui::StyleRefinement, build: ChildBuild) {
        // Native layout supplies the requested static-position alignment; safety
        // is applied once both geometries are available during prepaint.
        style.align_self = Some(build.alignment(self.align, false));
        let (items, _, content, justify) = style.safe_alignment.unwrap_or_default();
        style.safe_alignment = Some((items, false, content, justify));
    }
    pub fn wrap(
        self,
        child: AnyElement,
        vcx: ValueCx<'_>,
        layout: &std::rc::Rc<crate::layout::layout_state::LayoutState>,
    ) -> AnyElement {
        SafePlace {
            child,
            plan: self,
            values: vcx.keep(),
            layout: layout.clone(),
        }
        .hooked()
    }
    fn shift(
        &self,
        bounds: Bounds<Pixels>,
        window: &Window,
        vcx: ValueCx<'_>,
        anchors: &crate::layout::positioned::anchor::AnchorState,
    ) -> gpui::Point<Pixels> {
        let Some(flex) = self.positioning.flex_content(self.flex) else {
            return point(px(0.0), px(0.0));
        };
        let cb = if self.cb == 0 {
            Some(Bounds::new(point(px(0.0), px(0.0)), window.viewport_size()))
        } else {
            crate::layout::positioned::anchor::containing_bounds(self.cb, anchors)
        };
        let Some(cb) = cb else {
            return point(px(0.0), px(0.0));
        };
        let axis = |rect: Bounds<Pixels>| {
            if self.horizontal {
                (f32::from(rect.origin.x), f32::from(rect.size.width))
            } else {
                (f32::from(rect.origin.y), f32::from(rect.size.height))
            }
        };
        let (origin, extent) = axis(bounds);
        let (start, size) = axis(flex);
        let (cb_start, cb_size) = axis(cb);
        let margin = self
            .margin
            .map(|length| used_px(length, f32::from(cb.size.width), vcx));
        let placed = place(
            (extent + margin[0] + margin[1]).max(0.0),
            origin - margin[0],
            Span {
                start,
                end: start + size,
            },
            Span {
                start: cb_start,
                end: cb_start + cb_size,
            },
            self.from_end,
        );
        let delta = px(placed + margin[0] - origin);
        if self.horizontal {
            point(delta, px(0.0))
        } else {
            point(px(0.0), delta)
        }
    }
}

struct SafePlace {
    child: AnyElement,
    plan: Plan,
    /// Values of the document the plan's lengths come from.
    values: crate::values::ValueDoc,
    /// Layout state of the same document: containing-block registry.
    layout: std::rc::Rc<crate::layout::layout_state::LayoutState>,
}

/// A padding or margin of the probe or the plan in pixels against `basis`,
/// computed now: no layout length (`DefiniteLength::Math`) is made, so a
/// math function with a percentage interns nothing outside a style's
/// leases. The cascade already folded viewport units; a leftover one, or a
/// value that is not a length, adds nothing.
fn used_px(length: Option<Len>, basis: f32, vcx: ValueCx<'_>) -> f32 {
    let lengths = crate::style::computed::LenCx {
        basis: Some(basis),
        font: Some(crate::style::computed::FontCx::FALLBACK),
        viewport: None,
    };
    length.and_then(|l| lengths.px(l, vcx)).unwrap_or(0.0)
}
impl Wrap for SafePlace {
    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }

    fn prepaint(&mut self, bounds: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        let shift = self
            .plan
            .shift(bounds, window, self.values.vcx(), &self.layout.anchors);
        window.with_exact_element_offset(shift, |window| self.child.prepaint(window, cx));
    }
}

#[cfg(test)]
mod tests;
