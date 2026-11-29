//! Дети с ортогональным (вертикальным) режимом письма в блочном потоке.

use crate::dom::Node;
use crate::layout::box_kind::in_flow;
use crate::layout::writing_mode::orthogonal_fixed_child;
use crate::style::computed::{Align, Computed, Display};
use crate::style::values::value::{Len, px_lossy_zero};

/// Зеркальный ортогональный случай: ВЕРТИКАЛЬНЫЙ блок внутри горизонтального
/// контейнера. Его строчная ось — высота, и авто-размер по ней зажимается
/// высотой контейнера за вычетом вертикальных полей (css-writing-modes-3
/// §7.3). Доля полей здесь обычная — от ширины контейнера, её решает
/// раскладка сама.
pub(crate) fn orthogonal_vertical_children(children: Vec<Node>, container: &Computed) -> Vec<Node> {
    let has_vertical = children.iter().any(|n| match n {
        Node::Element(ch) => !ch.inline && ch.style.cascaded().wm().vertical(),
        _ => false,
    });
    if !has_vertical {
        return children;
    }
    let mut out = children;
    for node in out.iter_mut() {
        let Node::Element(ch) = node else { continue };
        if ch.inline || !ch.style.cascaded().wm().vertical() {
            continue;
        }
        if !in_flow(&ch.style.used()) {
            continue;
        }
        // Элемент СЕТКИ с невытягивающим выравниванием: по строчной оси
        // (у него вертикальной) он размером в содержимое, а не в область
        // (css-grid-1 §6.6 вместе с css-align-3 §6.1 — `stretch` растягивает,
        // остальное нет). Пока вертикальный абзац брал весь предел
        // ортогонального потока, эталоны `orthogonal-positioned-grid-items-*`
        // (`place-items: start`) вылезали за сетку на всю высоту окна.
        if matches!(
            container.reset_box_layout.display,
            Some(Display::Grid) | Some(Display::InlineGrid)
        ) && matches!(
            ch.style
                .used()
                .reset_flex
                .align_self
                .or(container.reset_flex.align_items),
            Some(Align::Start) | Some(Align::Center) | Some(Align::End) | Some(Align::Baseline)
        ) {
            ch.style.used_mut().reset_context.hug_inline = true;
        }
        // Корень с vertical-rl прижат к ПРАВОМУ краю окна (§8.2 principal
        // flow). Прижим самим стилем корня (align-self) — контейнеры-колонки
        // его уважают; для корня с ФОНОМ-КАРТИНКОЙ якорь ранее гасил
        // canvas-слой — тем страницам якорь не ставится.
        // Containment on the root or on `body` stops the propagation
        // (`wm_contained`): then `body` is no principal flow and is not
        // pinned (as in `layers`).
        if matches!(ch.tag.as_str(), "html" | "body")
            && ch.style.cascaded().wm().block_rl()
            && !ch.style.used().reset_context.wm_contained
            && ch.style.flow_align().is_none()
            && ch.style.used().reset_background.bg_image.is_none()
        {
            ch.style.set_flow_align(crate::style::computed::Align::End);
        }
        // Ordinary orthogonal blocks now compute their own used inline size.
        if orthogonal_fixed_child::normal_block_flow(&ch.style.used(), container) {
            ch.style.used_mut().reset_flex.flex_shrink = Some(0.0);
            continue;
        }
        if ch.style.used().reset_box_layout.height.is_some()
            || ch.style.used().reset_box_layout.max_height.is_some()
        {
            continue;
        }
        let margin = |l: Option<Len>| match l {
            Some(Len::Px(v)) => v,
            Some(Len::Pct(k)) => match container.reset_box_layout.width {
                Some(Len::Px(w)) => k * w,
                _ => 0.0,
            },
            _ => 0.0,
        };
        let margins = margin(ch.style.used().reset_box_layout.margin.top)
            + margin(ch.style.used().reset_box_layout.margin.bottom);
        ch.style.used_mut().reset_box_layout.max_height =
            Some(match container.reset_box_layout.height {
                Some(Len::Px(h)) => Len::Px((h - margins).max(0.0)),
                _ => Len::Pct(1.0),
            });
        // Тот же предел — и ПЕРЕНОСУ строк. Авто-строчный размер ортогонального
        // блока — shrink-to-fit к размеру, что «would stretch fit into … the
        // containing block’s size if that is fixed» (css-writing-modes-4
        // §7.3.2, Overview.bs:2175-2183), а stretch-fit вычитает поля ребёнка.
        // Blink: `length_utils.cc:117-146` (`kFitContent` →
        // `ShrinkToFit(available_size - margins.InlineSum())`), авто-длина
        // ортогонального ребёнка — `FitContent` (`length_utils.cc:555-569`).
        // `max_height` выше этого не даёт: вето `element()` «предок уже дал
        // предел» у вертикального блока без своей `height` оставляет предел
        // КОНТЕЙНЕРА, и текст переносился по 200 вместо 200 − 2·50
        // (`sizing-orthogonal-percentage-margin-001/002`: эталон с `height:
        // 100px` после сужения вето переносит по 100, тест — по 200).
        // Свой `ortho_limit` перебивает унаследованный при слиянии
        // (`style::cascade::inherit`: `own.ortho_limit.or(parent.ortho_limit)`); рамки и
        // отбивки ребёнка из него вычтет `element()`. Только блочный
        // контейнер (у сетки/гибкого содержащий блок другой) и только при
        // ненулевых полях — без них предел равен унаследованному.
        if let Some(Len::Px(h)) = container.reset_box_layout.height
            && margins > 0.0
            && matches!(
                container.reset_box_layout.display,
                None | Some(Display::Block)
            )
        {
            let px = px_lossy_zero;
            // Предел — внутренний размер СБ: при `border-box` заданная
            // высота включает его рамки и отбивки по той же оси.
            let inner = if container.reset_border.border_box == Some(true) {
                let b = container.borders();
                h - px(b.top)
                    - px(b.bottom)
                    - px(container.reset_box_layout.padding.top)
                    - px(container.reset_box_layout.padding.bottom)
            } else {
                h
            };
            ch.style
                .edit_tree(|t| t.ortho_limit = Some((inner - margins).max(0.0)));
        }
    }
    out
}
