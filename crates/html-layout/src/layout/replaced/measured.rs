//! Измеряемый замещаемый элемент `MeasuredReplaced`: раскладка меряется по природному
//! размеру и пропорции (или замыканием `ControlMeasure` у элементов форм), не фиксируя
//! автоматические предпочтительные размеры, а оформление перестраивается в `prepaint`
//! по неокруглённым размерам CSS. Элементы форм (CSS Images 3 §2) идут без пропорции.

use crate::hooks::{Hooks, IntoHooked};
use gpui::{
    AnyElement, App, AvailableSpace, Bounds, IntoElement, LayoutId, Pixels, Refineable, Style,
    Styled, Window, point, px, size,
};

pub type ControlMeasure = std::rc::Rc<
    dyn Fn(
        gpui::Size<Option<Pixels>>,
        gpui::Size<AvailableSpace>,
        &mut Window,
        &mut App,
    ) -> gpui::Size<Pixels>,
>;

/// Form controls have natural dimensions, but no natural aspect ratio (CSS Images 3 §2).
/// Keep that geometry available when intrinsic probes ignore author size constraints.
pub fn natural_control(painted: gpui::Div, natural: gpui::Size<Pixels>) -> AnyElement {
    natural_control_with(painted, natural, None)
}

pub fn natural_control_with(
    mut painted: gpui::Div,
    natural: gpui::Size<Pixels>,
    measure: Option<ControlMeasure>,
) -> AnyElement {
    let mut native = Style::default();
    native.refine(painted.style());
    let ratio = native.aspect_ratio;
    let painted = decoration(painted.overflow_hidden());
    MeasuredReplaced {
        image: painted.into_any_element(),
        style: native,
        natural,
        ratio,
        measure,
    }
    .hooked()
}

pub(super) fn decoration(mut painted: gpui::Div) -> gpui::Div {
    // Native decoration is clipped internally; the host keeps its authored overflow.
    // Putting hidden on the host would erase a flex item's automatic minimum.
    painted = painted.size_full();
    let inner = painted.style();
    inner.margin = Default::default();
    inner.min_size = Default::default();
    inner.max_size = Default::default();
    inner.calc_size = Some([None; 4]);
    inner.calc_size_max = Some([None; 2]);
    inner.calc_size_basis = Some([None; 6]);
    inner.sizing_keywords = None;
    inner.min_sizing_keywords = None;
    inner.max_sizing_keywords = None;
    inner.aspect_ratio = None;
    inner.content_box = Some(false);
    inner.flex_basis = None;
    inner.flex_grow = None;
    inner.flex_shrink = None;
    inner.position = None;
    inner.inset = Default::default();
    inner.align_self.take();
    inner.justify_self.take();
    painted
}

pub struct MeasuredReplaced {
    pub image: AnyElement,
    pub style: Style,
    pub natural: gpui::Size<Pixels>,
    pub ratio: Option<f32>,
    pub measure: Option<ControlMeasure>,
}

impl Hooks for MeasuredReplaced {
    type Layout = (Option<LayoutId>, LayoutId);
    type Prepaint = ();

    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> (LayoutId, Self::Layout) {
        // Replaced decoration has no layout contribution. Keep it out of
        // intrinsic probes and reused layout trees until a frame needs paint.
        let picture = (!self.style.item_is_replaced).then(|| self.image.request_layout(window, cx));
        let natural = self.natural;
        let ratio = self.ratio;
        let measure = self.measure.clone();
        let layout = window.request_measured_layout(
            self.style.clone(),
            move |known, available, window, cx| {
                let natural = if known.width.is_some() && known.height.is_some() {
                    natural
                } else {
                    measure
                        .as_ref()
                        .map_or(natural, |f| f(known, available, window, cx))
                };
                match (known.width, known.height, ratio) {
                    (Some(w), Some(h), _) => size(w, h),
                    (Some(w), None, Some(r)) => size(w, px(f32::from(w) / r)),
                    (None, Some(h), Some(r)) => size(px(f32::from(h) * r), h),
                    (Some(w), None, None) => size(w, natural.height),
                    (None, Some(h), None) => size(natural.width, h),
                    (None, None, _) => natural,
                }
            },
        );
        (layout, (picture, layout))
    }

    fn prepaint(
        &mut self,
        _bounds: Bounds<Pixels>,
        state: &mut Self::Layout,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::Prepaint {
        // Reconstruct the decoration from CSS dimensions, before pixel snapping.
        // Using snapped bounds enlarges a 34px box to 34.4px at scale 1.25,
        // making its percentage-painted content overlap a dotted border.
        let dimensions = window.layout_size_unrounded(state.1);
        let origin = window.layout_origin_unrounded(state.1);
        // Preserve the leaf's padding basis when its decoration becomes a
        // separate root. Only relative edges need the original geometry.
        if self.style.item_is_replaced && state.0.is_none() {
            let p = self.style.padding;
            if [p.left, p.right, p.top, p.bottom]
                .into_iter()
                .any(|v| !matches!(v, gpui::DefiniteLength::Absolute(_)))
                && let Some(used) = window.final_layout(state.1, window.layout_tree_id())
                && let Some(box_) = self.image.downcast_mut::<gpui::Div>()
            {
                let padding = &mut box_.style().padding;
                padding.left = Some(used.padding.left.into());
                padding.top = Some(used.padding.top.into());
                padding.right = Some(used.padding.right.into());
                padding.bottom = Some(used.padding.bottom.into());
            }
        }
        let picture = *state
            .0
            .get_or_insert_with(|| self.image.request_layout(window, cx));
        window.compute_layout(
            picture,
            size(
                AvailableSpace::Definite(dimensions.width),
                AvailableSpace::Definite(dimensions.height),
            ),
            cx,
        );
        window.set_layout_root_origin(picture, origin);
        self.image.prepaint_at(point(px(0.0), px(0.0)), window, cx);
    }

    fn paint(
        &mut self,
        _bounds: Bounds<Pixels>,
        _state: &mut Self::Layout,
        _prepaint: &mut Self::Prepaint,
        window: &mut Window,
        cx: &mut App,
    ) {
        self.image.paint(window, cx);
    }
}
