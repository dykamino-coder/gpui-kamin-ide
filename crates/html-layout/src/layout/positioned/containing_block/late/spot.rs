//! Проба и место заместителя (spot_probe, spot_place).

use super::super::SpotCell;
use super::LatePlace;
use crate::hooks::IntoHooked;
use crate::layout::positioned::spot_geometry;
use gpui::{AnyElement, IntoElement, Styled};

/// Нулевая распорка на месте элемента: занимает его место в потоке и
/// запоминает, где это место оказалось. `full` — распорка в потоке блоков (во
/// всю ширину), иначе — внутри строки. `line` — передача строчной коробки от
/// абзаца, который ставит распорку куском своей строки (`LineBoxSlot`).
pub fn spot_probe(
    spot: SpotCell,
    full: bool,
    line: Option<super::super::LineBoxSlot>,
    cx: &crate::layout::cx::LayoutCx,
) -> AnyElement {
    // The kind of probe is known when the box is built, before its layer places it
    // (`spot_place`): a block strut is the static-position source of a block-level box.
    let mut state = spot.get();
    state.block_strut = full;
    spot.set(state);
    let mut probe = gpui::div().h_0().flex_shrink_0();
    if full && spot.get().vertical {
        // Вертикальное письмо: блочный поток горизонтален (контейнер — ряд),
        // распорка встаёт колонкой нулевой ширины на месте элемента в потоке.
        probe = probe.w_0().h_full();
    } else if full {
        probe = probe.w_full();
    } else if spot.get().next_line.is_some() && !spot.get().vertical {
        // A block-level box's probe spans its line box: the hole's height is
        // the line height the static position steps over (`late_shift`).
        probe = gpui::div().w_0().flex_shrink_0();
        probe.style().align_self = Some(gpui::AlignItems::Stretch);
    } else {
        // Внутри строки распорка прижимается к её ВЕРХУ: на базовой линии
        // содержимое уезжало бы под строку.
        probe = probe.w_0();
        probe.style().align_self = Some(gpui::AlignItems::FlexStart);
    }
    // The strut only marks where an out-of-flow box would have been: it is
    // not in-flow content and never gives its container a baseline (CSS 2.1
    // §10.8.1; an inline-block holding only an abspos aligns by its bottom
    // margin edge — `align-self-static-position-001-ref`).
    probe.style().no_inline_block_baseline = Some(true);
    spot_geometry::probe(
        spot,
        full,
        line,
        probe.into_any_element(),
        cx.deferred.vertical_paint.clone(),
        cx.deferred.paint.clone(),
    )
}

/// The placeholder at the end of the list: painted last, it stands where its probe stood.
/// The box is a direct child of the layer's owner: that box's padding box is the
/// containing block the insets, percentages and the static-position rectangle resolve against
/// (css-position-3 §2.1), and no wrapper of its own may stand in for it. Layout places it at
/// its probe (`source::static_source`); `LatePlace` shifts it in prepaint only where the
/// probe's geometry is not in the containing block's layout.
pub(crate) fn spot_place(spot: SpotCell, child: AnyElement) -> AnyElement {
    LatePlace { child, spot }.hooked()
}
