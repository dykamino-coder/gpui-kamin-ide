//! Sticky boxes (`position: sticky`): a probe that records the parent's box
//! and the visible part of the scrollport, and the `Sticky` wrapper with the
//! thresholds from `inset`.
//!
//! A sticky box paints at its stack level in the queue of its stacking context,
//! above the flow scrolling under it (css-position-3 §stickypos), inside its
//! scroller and its scroll node.

use crate::hooks::IntoHooked;
use crate::style::computed::Computed;
use crate::style::values::value::Len;
use gpui::{AnyElement, IntoElement, Styled};

pub mod element;

/// Распорка, снимающая коробку родителя и видимую часть ленты.
///
/// Абсолютная и во весь родитель: так её собственный прямоугольник и есть
/// коробка родителя, а обрезка на замере — это видимая часть прокрутки.
pub(crate) fn sticky_probe(frame: crate::interactive::sticky::element::StickyCell) -> AnyElement {
    gpui::canvas(
        move |bounds, window, _| {
            frame.set(crate::interactive::sticky::element::StickyFrame {
                container: Some(bounds),
                // Under a scroll node the content mask is its interest
                // rect (what a scrolled replay may show), not the scrollport.
                viewport: Some(window.scroll_visible_mask()),
            });
        },
        |_, _, _, _| {},
    )
    .absolute()
    .top_0()
    .left_0()
    .size_full()
    .into_any_element()
}

/// Обернуть элемент липкой рамкой, если `position: sticky`.
pub(crate) fn sticky_wrap(
    el: AnyElement,
    node: u64,
    c: &Computed,
    frame: &crate::interactive::sticky::element::StickyCell,
    // The box's link in the shift chain its subtree was built with
    // (`ScrollContext::sticky`).
    link: Option<crate::interactive::scroll_extent::StickyShift>,
) -> AnyElement {
    if c.reset_positioned.position != Some(crate::style::computed::Position::Sticky) {
        return el;
    }
    let side = |l: Option<Len>| match l {
        Some(Len::Px(v)) => Some(v),
        Some(Len::Auto) | None => None,
        // Проценты у порога считаются от видимой части; её размер известен
        // только на отрисовке, поэтому берём ноль — как `top: 0`.
        Some(_) => Some(0.0),
    };
    let link = link.unwrap_or_else(|| crate::interactive::scroll_extent::ShiftLink::inside(None));
    let mut wrapper = crate::interactive::sticky::element::Sticky::new(el, frame.clone(), link);
    wrapper.node = node;
    wrapper.top = side(c.reset_positioned.inset.top);
    wrapper.bottom = side(c.reset_positioned.inset.bottom);
    wrapper.left = side(c.reset_positioned.inset.left);
    wrapper.right = side(c.reset_positioned.inset.right);
    wrapper.hooked()
}
