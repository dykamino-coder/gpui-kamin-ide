//! Layout of one fragment copy before its heap-backed prepaint visit.

use gpui::{App, Pixels, Window, point, px, size};

/// Копия раскладывается ЦЕЛИКОМ и поднимается на срез: видимой её часть делает
/// маска в отрисовке. Свой кадр: раскладка копии не держит место в цепочке
/// вложенных prepaint.
#[inline(never)]
pub(super) fn layout_frag(
    el: &mut gpui::AnyElement,
    at: gpui::Point<Pixels>,
    (col_w, full_h): (f32, f32),
    rtl_root_in_ltr: bool,
    window: &mut Window,
    cx: &mut App,
) -> gpui::Size<Pixels> {
    let avail = size(
        gpui::AvailableSpace::Definite(px(col_w)),
        gpui::AvailableSpace::Definite(px(full_h)),
    );
    let laid = el.layout_as_root_at(at, avail, window, cx);
    // Корень rtl taffy ставит у правого края колонки; содержащий блок ltr —
    // вернуть к левому (`Par::rtl_root_in_ltr`).
    if rtl_root_in_ltr && f32::from(laid.width) < col_w {
        let back = px(col_w - f32::from(laid.width));
        return el.layout_as_root_at(point(at.x - back, at.y), avail, window, cx);
    }
    laid
}
