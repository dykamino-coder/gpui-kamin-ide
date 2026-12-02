//! Позиционированные дети потока блоков: держатель краёв и слой статической позиции.
use crate::layout::order::paint_last_ok;
use crate::style::computed::BoxStyle;
mod holder;
pub(crate) use holder::inset_holder_box;

use crate::dom::Element;
use crate::layout::block::struts::margin_px;
use crate::layout::positioned::containing_block::Spot;
use crate::layout::positioned::static_position::{static_line_align, static_self_align};
use crate::paint::stacking::layered;
use gpui::{AnyElement, IntoElement, ParentElement, Styled, div};

#[allow(clippy::too_many_arguments)]
pub(crate) fn static_position_layer(
    e: &Element,
    inherited: &BoxStyle,
    built: AnyElement,
    layer_ok: bool,
    under_tf: bool,
    nodes: &crate::layout::positioned::predicates::Siblings<'_>,
    idx: usize,
    paint_key: u64,
    out: &mut Vec<gpui::AnyElement>,
    below_zs: &mut Vec<i32>,
    mut below_run_start: usize,
    mut below_run_end: usize,
    cx: &crate::layout::cx::LayoutCx,
) -> (usize, usize) {
    // Позиционированный элемент рисуется ПОВЕРХ обычного
    // содержимого (CSS 2.1 §9.9, шаг 8) и без заданного `z-index`:
    // без верхнего слоя следующий за ним сосед закрашивал его
    // собой — блок стоял на месте, но был не виден (проба:
    // абсолютный кусок между «AA» и «BB» пропадал целиком, хотя
    // один в блоке рисовался верно).
    //
    // Позиционированный элемент рисуется ПОВЕРХ обычного
    // содержимого (CSS 2.1 §9.9, шаг 8), а порядок отрисовки у нас
    // — порядок детей. Отложенная отрисовка тут не работает ни в
    // каком виде (вложенная отложенная отрисовка в GPUI запрещена,
    // см. `paint::stacking::layered`), поэтому содержимое уходит
    // ПОСЛЕДНИМ ребёнком родителя, а на своём месте остаётся
    // нулевая распорка с холстом-щупом. Разницу их положений
    // элемент забирает отрицательным полем — так он оказывается
    // там же, где был, но рисуется последним.
    // Отрицательный `z-index` рисуется ПОД содержимым потока
    // (CSS 2.1 §9.9, шаг 3), поэтому в верхний слой он не идёт:
    // там его место — поверх всего.
    let below = e
        .style
        .used()
        .reset_positioned
        .z_index
        .is_some_and(|z| z < 0);
    let spot: crate::layout::positioned::containing_block::SpotCell = Default::default();
    // In a vertical parent the flag means "inline-start is the bottom":
    // `direction: rtl` of `vertical-*`, `ltr` of `sideways-lr` (§6.4).
    let wm = inherited.wm();
    let rtl = if wm.vertical() {
        wm.inline_start() == crate::style::computed::writing_mode::Side::Bottom
    } else {
        wm.rtl()
    };
    spot.set({
        let mut s = Spot::default();
        s.node = e.node_id;
        s.rtl = rtl;
        s.vertical = wm.vertical();
        s.vertical_rl = wm.block_rl();
        s.own_vertical = e.style.cascaded().wm().vertical();
        s.replaced = matches!(
            e.tag.as_str(),
            "img" | "iframe" | "video" | "canvas" | "object" | "embed" | "svg"
        );
        s.line_align = static_line_align(e, inherited);
        s.self_align = static_self_align(e, inherited);
        s
    });
    let probe =
        crate::layout::positioned::containing_block::spot_probe(spot.clone(), true, None, cx);
    // Margins shift an absolute box away from its static position
    // (CSS 2.1 §10.3.7: auto insets = static position + margin).
    let ml = margin_px(
        e.style.used().reset_box_layout.margin.left,
        &e.style.used(),
        cx.vcx(),
    )
    .unwrap_or(0.0);
    let mt = margin_px(
        e.style.used().reset_box_layout.margin.top,
        &e.style.used(),
        cx.vcx(),
    )
    .unwrap_or(0.0);
    // In the late layer the box is a direct child of its parent, placed at
    // the strut by the parent's positioning pass (`late::source`): the
    // margins move it off the static position there, and the shrink-to-fit
    // width is the inset-modified containing block from that position
    // (css-position-3 §4.1). The margins are kept for a box the paint step
    // still moves (`placed_bounds` adds `free_margin`).
    let in_place = below || cx.position.geometry_record.is_some();
    if !in_place {
        let mut state = spot.get();
        state.free_margin = (ml, mt);
        spot.set(state);
    }
    // A positive `z-index` orders the box above the auto/0
    // positioned boxes (CSS 2.1 §9.9 steps 8–9), as on the
    // CB-layer path above: `scalex` — a static-position abspos
    // with `z-index: 11` painted under its `z-index: 10` sibling.
    let built = if !below
        && e.style
            .used()
            .reset_positioned
            .z_index
            .is_some_and(|z| z > 0)
    {
        layered(built, &e.style.used(), inherited, layer_ok, under_tf, cx)
    } else {
        built
    };
    // Абсолют на статической позиции — тоже шаг 8: в собирателе
    // он встаёт среди позиционированных по ключу, а не поверх
    // всех соседей контейнера.
    // Source geometry is recorded without paint (`geometry_record`): the late
    // layer would lay the box out at the end of its parent and move it onto
    // the probe only when painting, so the source box and the flow it
    // continues would start at different places. Laid out in place, the box
    // is at its static position in layout itself (CSS 2.1 §10.3.7, §10.6.4).
    let taken = if in_place {
        Some(built)
    } else if paint_last_ok(e, nodes.after(idx), cx) {
        cx.position.state.late_push(
            spot,
            crate::paint::coordinator::PaintLast::new(built)
                .key(paint_key)
                .into_any_element(),
        )
    } else {
        cx.position.state.late_push(spot, built)
    };
    match taken {
        None => out.push(probe),
        Some(kept) => {
            // Проверено: заворачивать `kept` в `Underlay` без гейта по
            // родителю, чтобы коробка с отрицательным `z-index` легла
            // ПОД поток (§9.9 шаг 3), для семей *shape* ничего не
            // меняет — подложка порядок не меняет: нижним слоям сцена
            // даёт общий номер, а сортировка устойчива. Тройку
            // `spec-examples/shape-outside-004…006` держит гейт
            // `x_set && y_set` в `movable`, и возвращать её надо
            // порядком краски, а не слоем.
            // Отрицательный `z-index` принадлежит БЛИЖАЙШЕМУ контексту
            // наложения (CSS 2.1 прил. E, шаг 3), а позиционированный
            // родитель с `z-index: auto` его не образует: ребёнок
            // обязан лечь ПОД его фон (шаг 8 родителя выше шага 3
            // корня). Держатель на месте красил ребёнка после фона
            // родителя — красный поверх зелёного
            // (`z-index-abspos-001`). Подложка — тот же приём, что у
            // относительного с `z<0` ниже по функции. Обёртка без
            // гейта по родителю ничего не даёт (см. выше);
            // `!cb_ancestor` держит правку там,
            // где контекст наверняка корневой (у `fixed-pos-stacking-001`
            // выше стоит `fixed` — он контекст, туда не заходим).
            // Ближайший контекст — корневой (`nested_context`), значит
            // шаг 3 корня: под потоком и под фоном любых предков, в том
            // числе позиционированных без `z-index` выше родителя.
            let kept = if below && !crate::paint::stacking::nested_context(inherited) {
                crate::hooks::IntoHooked::hooked(crate::paint::effects::underlay::Underlay::new(
                    kept,
                ))
            } else {
                kept
            };
            let contiguous = below && out.len() == below_run_end;
            let holder = div().relative().w_full().h_0().flex_shrink_0();
            // Recorded in place, the static position of an `rtl` parent is
            // its inline-end edge (CSS 2.1 §10.3.7), as `spot_place` anchors
            // the late layer's box.
            let holder = if !below && rtl && !wm.vertical() {
                holder.flex().flex_row().justify_end()
            } else {
                holder
            };
            out.push(holder.child(kept).into_any_element());
            if below {
                if !contiguous {
                    below_run_start = out.len() - 1;
                    below_zs.clear();
                }
                below_zs.push(e.style.used().reset_positioned.z_index.unwrap_or(0));
                let mut at = below_zs.len() - 1;
                while at > 0 && below_zs[at - 1] > below_zs[at] {
                    below_zs.swap(at - 1, at);
                    out.swap(below_run_start + at - 1, below_run_start + at);
                    at -= 1;
                }
                below_run_end = out.len();
            }
        }
    }
    (below_run_start, below_run_end)
}
