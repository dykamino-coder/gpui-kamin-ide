//! apply_layout, этап размеров: природный размер холста, абсолютные, гибкие элементы,
//! width/height/min/max с учётом border-box, aspect-ratio как автоминимум.

use super::*;
use crate::style::computed::BoxStyle;
use crate::style::values::value::px_strict;
use crate::values::ValueCx;

pub(super) fn layout_sizing(
    mut d: Div,
    c: &BoxStyle,
    sizes: &BoxDimensions,
    pad_x: f32,
    pad_y: f32,
    vcx: ValueCx<'_>,
) -> Div {
    // Природный размер холста под порогами — таблица CSS 2.1 §10.4 для
    // замещаемых с соотношением сторон. Обе оси `<canvas>` пришли из
    // атрибутов (`attr_sized`), то есть это natural size, а не заданный
    // автором размер (HTML §4.12.5; холста нет среди «dimension attributes»
    // HTML Rendering §15.3.10): нарушенный порог одной оси переносится на
    // другую через соотношение, а не просто режет свою ось. Раньше
    // `<canvas width=200 height=200 style="max-height: 100px">` выходил
    // 200×100 вместо 100×100 (`percent-height-replaced-in-percent-cell-002`).
    // Пороги и размеры здесь — content-box, отбивки добавит цикл ниже.
    let natural_fit: Option<(f32, f32)> = if !sizes.measured_replaced
        && c.reset_box_layout.attr_sized.0
        && c.reset_box_layout.attr_sized.1
        && let (Some(Len::Px(w)), Some(Len::Px(h))) = (sizes.preferred[0], sizes.preferred[1])
        && w > 0.0
        && h > 0.0
    {
        let px_of = px_strict;
        let min_w = px_of(sizes.minimum[0]).unwrap_or(0.0);
        let min_h = px_of(sizes.minimum[1]).unwrap_or(0.0);
        // §10.4: «max-width/max-height … less than min-* is treated as min-*».
        let max_w = px_of(sizes.maximum[0]).unwrap_or(f32::INFINITY).max(min_w);
        let max_h = px_of(sizes.maximum[1]).unwrap_or(f32::INFINITY).max(min_h);
        let r = w / h;
        let fit = if w > max_w && h > max_h {
            if max_w / w <= max_h / h {
                (max_w, (max_w / r).max(min_h))
            } else {
                ((max_h * r).max(min_w), max_h)
            }
        } else if w < min_w && h < min_h {
            if min_w / w <= min_h / h {
                ((min_h * r).min(max_w), min_h)
            } else {
                (min_w, (min_w / r).min(max_h))
            }
        } else if w < min_w && h > max_h {
            (min_w, max_h)
        } else if w > max_w && h < min_h {
            (max_w, min_h)
        } else if w > max_w {
            (max_w, (max_w / r).max(min_h))
        } else if w < min_w {
            (min_w, (min_w / r).min(max_h))
        } else if h > max_h {
            ((max_h * r).max(min_w), max_h)
        } else if h < min_h {
            ((min_h * r).min(max_w), min_h)
        } else {
            (w, h)
        };
        (fit != (w, h) && fit.0.is_finite() && fit.1.is_finite()).then_some(fit)
    } else {
        None
    };
    // Positioned boxes cannot use the intrinsic grid wrapper: it would change
    // their containing block. Preserve authored keywords for native measurement.
    if matches!(
        c.reset_positioned.position,
        Some(Position::Absolute) | Some(Position::Fixed)
    ) {
        d.style().sizing_keywords = Some(intrinsic_size::keywords_with_dimensions(c, sizes));
    } else if c.reset_box_layout.stretch_size[..2].contains(&true) {
        // Stretch fills the margin box, even on a normal block whose
        // intrinsic keywords would otherwise be handled by a wrapper.
        let keywords = intrinsic_size::keywords_with_dimensions(c, sizes);
        d.style().sizing_keywords =
            Some(keywords.map(|k| k.filter(|v| matches!(v, gpui::CssSizingKeyword::Stretch))));
    }
    // Explicit flex constraints must preserve the preferred size / flex basis.
    // Native layout measures their intrinsic border-box sizes independently.
    let stretch = c.reset_box_layout.stretch_size;
    let intrinsic = c.reset_flex.flex_item || sizes.measured_replaced;
    if intrinsic || stretch[2..].contains(&true) {
        let kw = |l: Option<Len>, slot: usize| match l {
            Some(Len::Pct(_)) if stretch[slot] => Some(gpui::CssSizingKeyword::Stretch),
            Some(Len::MinContent) if intrinsic => Some(gpui::CssSizingKeyword::MinContent),
            Some(Len::MaxContent) if intrinsic => Some(gpui::CssSizingKeyword::MaxContent),
            // A replaced leaf has equal min/max-content contributions.
            Some(Len::FitContent) if sizes.measured_replaced => {
                Some(gpui::CssSizingKeyword::MaxContent)
            }
            _ => None,
        };
        d.style().min_sizing_keywords = Some([kw(sizes.minimum[0], 2), kw(sizes.minimum[1], 4)]);
        d.style().max_sizing_keywords = Some([kw(sizes.maximum[0], 3), kw(sizes.maximum[1], 5)]);
    }
    for (val, f) in [
        (
            natural_fit.map(|f| Len::Px(f.0)).or(sizes.preferred[0]),
            0u8,
        ),
        (natural_fit.map(|f| Len::Px(f.1)).or(sizes.preferred[1]), 1),
        (sizes.minimum[0], 2),
        (sizes.minimum[1], 3),
        (sizes.maximum[0], 4),
        (sizes.maximum[1], 5),
    ] {
        let Some(l) = val else { continue };
        // Размер по содержимому длиной не выражается: его ставит
        // обёртка-сетка (`render::content_sized`). Здесь он обязан
        // ПРОПУСКАТЬСЯ, иначе доходит до общей ветки и становится долей
        // родителя в сто процентов — то есть ровно обратным по смыслу.
        if matches!(
            l,
            Len::Auto | Len::MinContent | Len::MaxContent | Len::FitContent
        ) {
            continue;
        }
        let Some(l) = size_percent::resolve_cyclic_size_percentage(c, l, f, vcx) else {
            continue;
        };
        // Доли считаются от родителя и компенсации не требуют.
        let l = match l {
            Len::Px(v) if f % 2 == 0 => Len::Px(v + pad_x),
            Len::Px(v) => Len::Px(v + pad_y),
            other => other,
        };
        // Ключевое слово содержимого в `min-height`/`max-height` (css-sizing-3
        // §4.1): в блочной оси min-content = max-content = высота содержимого,
        // поэтому `min-height: max-content` даёт used = max(H, содержимое),
        // а `max-height: max-content` — min(H, содержимое). Заданная высота
        // становится соответствующим пределом, сама ось — auto
        // (`block-size-with-min-or-max-content-*`).
        let kw = |l: Option<Len>| {
            matches!(
                l,
                Some(Len::MinContent) | Some(Len::MaxContent) | Some(Len::FitContent)
            )
        };
        if !sizes.measured_replaced
            && (!c.reset_flex.flex_item
                || matches!(sizes.minimum[1], Some(Len::FitContent))
                || matches!(sizes.maximum[1], Some(Len::FitContent)))
            && f == 1
            && let Len::Px(h) = l
        {
            if kw(sizes.minimum[1]) {
                d = d.min_h(px(h));
                continue;
            }
            if kw(sizes.maximum[1]) {
                d = d.max_h(px(h));
                continue;
            }
        }
        // Смесь «доля ± точки»: поправка `content-box` едет в точечную часть,
        // доля считается от родителя и поправки не требует. Новая пара НЕ
        // кладётся в арену (`calc_store` на каждом кадре раздувал бы её).
        let g = match l {
            Len::Calc(i) => match crate::style::values::value::calc_get(i, vcx).pct_px() {
                Some((pct, add)) => {
                    gpui::DefiniteLength::Calc(add + if f % 2 == 0 { pad_x } else { pad_y }, pct)
                }
                None => len_to_gpui(l, vcx),
            },
            // A math function with a percentage: the correction joins its
            // value, as the point part of a pair above.
            Len::Math(_) => match len_to_gpui(l, vcx) {
                gpui::DefiniteLength::Math(m) => {
                    gpui::DefiniteLength::Math(m.plus(if f % 2 == 0 { pad_x } else { pad_y }))
                }
                g => g,
            },
            _ => len_to_gpui(l, vcx),
        };
        d = match f {
            0 => d.w(g),
            1 => d.h(g),
            2 => d.min_w(g),
            3 => d.min_h(g),
            4 => d.max_w(g),
            _ => d.max_h(g),
        };
    }
    // Автоминимум по содержимому в ratio-зависимой оси (css-sizing-4 §5.2:
    // «its min-content size capped by its maximum size»): размер из
    // соотношения идёт МИНИМУМОМ этой оси, сам размер остаётся auto — used =
    // max(ratio-размер, содержимое). Отношение в раскладку при этом не
    // отдаётся, иначе taffy зафиксировал бы ось (`block-aspect-ratio-009/…`,
    // `flex-aspect-ratio-040/…`).
    if !sizes.measured_replaced
        && ratio_as_auto_min(c, sizes)
        && let Some(r) = c.reset_shapes.aspect_ratio
    {
        // Определённая ось сперва зажимается своими min/max (§5.1 «size
        // transfers»: `block-aspect-ratio-033`); при `box-sizing: border-box`
        // отношение считается по border-box (§5.1), размеры здесь —
        // content-box, поэтому отбивки прибавляются до переноса и
        // вычитаются после (`intrinsic-size-012`).
        let clamp = |v: f32, lo: Option<Len>, hi: Option<Len>| {
            let v = match lo {
                Some(Len::Px(l)) => v.max(l),
                _ => v,
            };
            match hi {
                Some(Len::Px(h)) => v.min(h),
                _ => v,
            }
        };
        let bb = sizes.border_box;
        match (sizes.preferred[0], sizes.preferred[1]) {
            (Some(Len::Px(w)), _) => {
                let w = clamp(w, sizes.minimum[0], sizes.maximum[0]);
                let mh = if bb { (w + pad_x) / r - pad_y } else { w / r };
                let mh = clamp(mh.max(0.0), None, sizes.maximum[1]);
                d = d.min_h(px(mh + pad_y));
                d.style().aspect_ratio_preferred_size = Some([None, Some(mh + pad_y)]);
            }
            (_, Some(Len::Px(h))) => {
                let h = clamp(h, sizes.minimum[1], sizes.maximum[1]);
                let mw = if bb { (h + pad_y) * r - pad_x } else { h * r };
                let mw = clamp(mw.max(0.0), None, sizes.maximum[0]);
                d = d.min_w(px(mw + pad_x));
                d.style().aspect_ratio_preferred_size = Some([Some(mw + pad_x), None]);
            }
            _ => {}
        }
    }
    d
}
