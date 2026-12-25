//! Интерполяция вычисленного CSS-стиля между разрешёнными кадрами.

use crate::style::computed::Computed;
use crate::style::values::value::Len;
use crate::values::ValueCx;

/// Интерполяция стиля между кадрами анимации.
///
/// Sampled layout properties rebuild the formatting node in `animation_live`.
pub fn frame_at(frames: &[(f32, Computed)], t: f32, vcx: ValueCx<'_>) -> Computed {
    let t = t.clamp(0.0, 1.0);
    let mut prev = &frames[0];
    let mut next = &frames[frames.len() - 1];
    for pair in frames.windows(2) {
        if t >= pair[0].0 && t <= pair[1].0 {
            prev = &pair[0];
            next = &pair[1];
            break;
        }
    }
    let span = (next.0 - prev.0).max(0.0001);
    let progress = ((t - prev.0) / span).clamp(0.0, 1.0);
    let k = prev
        .1
        .reset_context
        .animation_easing
        .unwrap_or_default()
        .sample(progress, false);
    let mut out = prev.1.clone();
    let lerp = |a: f32, b: f32| a + (b - a) * k;
    if let (Some(a), Some(b)) = (prev.1.reset_effects.opacity, next.1.reset_effects.opacity) {
        out.reset_effects.opacity = Some(lerp(a, b));
    }
    let mix = |a: crate::style::values::value::Color, b: crate::style::values::value::Color| {
        crate::style::values::value::Color {
            r: lerp(a.r, b.r),
            g: lerp(a.g, b.g),
            b: lerp(a.b, b.b),
            a: lerp(a.a, b.a),
        }
    };
    if let (Some(a), Some(b)) = (
        prev.1.reset_background.background,
        next.1.reset_background.background,
    ) {
        out.reset_background.background = Some(mix(a, b));
    }
    if let (Some(a), Some(b)) = (prev.1.inh.ui.color, next.1.inh.ui.color) {
        out.inh.ui.color = Some(mix(a, b));
    }
    // Border colours mix as used colours, `currentcolor` the colour of each
    // frame (css-color-4 §6.4); a side equal in both follows `color`.
    let (a, b) = (
        &prev.1.reset_border.border_colors,
        &next.1.reset_border.border_colors,
    );
    for side in (0..4).filter(|&side| a[side] != b[side]) {
        let used = |frame: &Computed| frame.used_border_color(side);
        out.reset_border.border_colors[side] = mix(used(&prev.1), used(&next.1)).into();
    }
    let len = |a: Option<Len>, b: Option<Len>| -> Option<Len> {
        match (a?, b?) {
            (Len::Px(x), Len::Px(y)) => Some(Len::Px(lerp(x, y))),
            (Len::Pct(x), Len::Pct(y)) => Some(Len::Pct(lerp(x, y))),
            // Разные природы (`0px → 200vw`, `0% → 200vw`) — покомпонентно,
            // как `calc()`; несводимая смесь — ближайший кадр.
            (x, y) => Some(crate::style::values::value::lerp_len(x, y, k, vcx).unwrap_or(x)),
        }
    };
    out.reset_box_layout.width = len(prev.1.reset_box_layout.width, next.1.reset_box_layout.width)
        .or(out.reset_box_layout.width);
    out.reset_box_layout.height = len(
        prev.1.reset_box_layout.height,
        next.1.reset_box_layout.height,
    )
    .or(out.reset_box_layout.height);
    out.inh.font.font_size =
        len(prev.1.inh.font.font_size, next.1.inh.font.font_size).or(out.inh.font.font_size);
    let (a, b) = (
        &prev.1.reset_box_layout.margin,
        &next.1.reset_box_layout.margin,
    );
    let margin = &mut out.reset_box_layout.margin;
    margin.top = len(a.top, b.top).or(margin.top);
    margin.right = len(a.right, b.right).or(margin.right);
    margin.bottom = len(a.bottom, b.bottom).or(margin.bottom);
    margin.left = len(a.left, b.left).or(margin.left);
    // Фильтры интерполируются покомпонентно; `none` = нейтральный
    // (filter-effects-1 §Interpolation, css-filters-animation-*).
    if prev.1.reset_effects.filter.is_some() || next.1.reset_effects.filter.is_some() {
        let a = prev
            .1
            .reset_effects
            .filter
            .unwrap_or_else(crate::style::computed::Filter::neutral);
        let b = next
            .1
            .reset_effects
            .filter
            .unwrap_or_else(crate::style::computed::Filter::neutral);
        out.reset_effects.filter = Some(a.lerp(&b, k));
        // Цветовые функции — в порядке записи списков (Filter Effects 1 §5).
        out.reset_effects.scrollbar_filter_ops =
            crate::style::computed::Filter::interpolate_operations(
                &prev.1.reset_effects.scrollbar_filter_ops,
                &next.1.reset_effects.scrollbar_filter_ops,
                k,
            );
    }
    if prev.1.reset_effects.backdrop_blur.is_some() || next.1.reset_effects.backdrop_blur.is_some()
    {
        out.reset_effects.backdrop_blur = Some(lerp(
            prev.1.reset_effects.backdrop_blur.unwrap_or(0.0),
            next.1.reset_effects.backdrop_blur.unwrap_or(0.0),
        ));
    }
    // Цветовые функции подложки — покомпонентно, как у `filter`: эталоны
    // `css-backdrop-filters-animation-*` — статический `backdrop-filter`
    // середины, и без интерполяции тест разошёлся бы с ним.
    if prev.1.reset_effects.backdrop_color.is_some()
        || next.1.reset_effects.backdrop_color.is_some()
    {
        let a = prev
            .1
            .reset_effects
            .backdrop_color
            .unwrap_or_else(crate::style::computed::Filter::neutral);
        let b = next
            .1
            .reset_effects
            .backdrop_color
            .unwrap_or_else(crate::style::computed::Filter::neutral);
        out.reset_effects.backdrop_color = Some(crate::style::computed::Filter {
            grayscale: lerp(a.grayscale, b.grayscale),
            brightness: lerp(a.brightness, b.brightness),
            saturate: lerp(a.saturate, b.saturate),
            invert: lerp(a.invert, b.invert),
            sepia: lerp(a.sepia, b.sepia),
            opacity: lerp(a.opacity, b.opacity),
            hue_rotate: lerp(a.hue_rotate, b.hue_rotate),
            contrast: lerp(a.contrast, b.contrast),
            blur: 0.0,
        });
    }
    // `drop-shadow()` — покомпонентно; у `none` — тень с нулевыми длинами и
    // цветом `transparent` (filter-effects-1 Overview.bs:3460-3463, :418).
    // Цвет — в умноженном на альфу виде: `black → transparent` на середине
    // даёт `rgba(0,0,0,0.5)` (`css-filters-animation-drop-shadow`).
    if prev.1.reset_effects.drop_shadow.is_some() || next.1.reset_effects.drop_shadow.is_some() {
        let none = crate::style::computed::Shadow {
            x: 0.0,
            y: 0.0,
            blur: 0.0,
            spread: 0.0,
            color: crate::style::values::value::Color::default().into(),
        };
        let a = prev
            .1
            .reset_effects
            .drop_shadow
            .clone()
            .unwrap_or(none.clone());
        let b = next.1.reset_effects.drop_shadow.clone().unwrap_or(none);
        // Interpolation works on used colors (`currentcolor` of each frame).
        let ca = a.used_color(prev.1.current_color());
        let cb = b.used_color(next.1.current_color());
        let alpha = lerp(ca.a, cb.a);
        let pm = |x: f32, y: f32| {
            if alpha > 0.0 {
                lerp(x * ca.a, y * cb.a) / alpha
            } else {
                0.0
            }
        };
        out.reset_effects.drop_shadow = Some(crate::style::computed::Shadow {
            x: lerp(a.x, b.x),
            y: lerp(a.y, b.y),
            blur: lerp(a.blur, b.blur),
            spread: lerp(a.spread, b.spread),
            color: crate::style::values::value::Color {
                r: pm(ca.r, cb.r),
                g: pm(ca.g, cb.g),
                b: pm(ca.b, cb.b),
                a: alpha,
            }
            .into(),
        });
    }
    // `translate`/`rotate`/`scale`: `none` с одной стороны заменяется
    // тождеством (css-transforms-2 §individual-transforms: 0px, 0deg, 1).
    // Сдвиг раньше смешивался только при ОБОИХ значениях, и `to { translate:
    // … }` над стилем без сдвига стоял на месте.
    if prev.1.reset_transforms.translate.is_some() || next.1.reset_transforms.translate.is_some() {
        let zero = (Len::Px(0.0), Len::Px(0.0));
        let (a, b) = (
            prev.1.reset_transforms.translate.unwrap_or(zero),
            next.1.reset_transforms.translate.unwrap_or(zero),
        );
        out.reset_transforms.translate = Some((
            len(Some(a.0), Some(b.0)).unwrap_or(a.0),
            len(Some(a.1), Some(b.1)).unwrap_or(a.1),
        ));
    }
    if prev.1.reset_transforms.rotate_prop.is_some()
        || next.1.reset_transforms.rotate_prop.is_some()
    {
        out.reset_transforms.rotate_prop = Some(lerp(
            prev.1.reset_transforms.rotate_prop.unwrap_or(0.0),
            next.1.reset_transforms.rotate_prop.unwrap_or(0.0),
        ));
    }
    if prev.1.reset_transforms.scale_prop.is_some() || next.1.reset_transforms.scale_prop.is_some()
    {
        let (a, b) = (
            prev.1.reset_transforms.scale_prop.unwrap_or((1.0, 1.0)),
            next.1.reset_transforms.scale_prop.unwrap_or((1.0, 1.0)),
        );
        out.reset_transforms.scale_prop = Some((lerp(a.0, b.0), lerp(a.1, b.1)));
    }
    // `transform` — разложенными матрицами (`Transform::lerp_2d`,
    // css-transforms-1 §matrix-interpolation); `none` — тождество. Объёмный
    // список или необратимая сторона — дискретно, ближайшим кадром (как было).
    if prev.1.reset_transforms.transform.is_some() || next.1.reset_transforms.transform.is_some() {
        let a = prev.1.reset_transforms.transform.unwrap_or_default();
        let b = next.1.reset_transforms.transform.unwrap_or_default();
        if a.lin != b.lin || a.tr != b.tr || a.m4 != b.m4 {
            let mixed = (!a.has_3d && !b.has_3d).then(|| a.lerp_2d(&b, k)).flatten();
            // A pair that cannot be interpolated animates discretely, switching
            // at the midpoint (css-transforms-1 §interpolation-of-transforms,
            // web-animations-1 §discrete).
            let near = if k < 0.5 { prev } else { next };
            out.reset_transforms.transform = mixed.or(near.1.reset_transforms.transform);
        }
    }
    // Отдельное свойство — тоже преобразование: коробка с ним несёт
    // `transform` (так делает и разбор `rotate`/`scale`), иначе
    // `transformed()` вышел бы раньше свёртки.
    if (out.reset_transforms.rotate_prop.is_some() || out.reset_transforms.scale_prop.is_some())
        && out.reset_transforms.transform.is_none()
    {
        out.reset_transforms.transform = Some(Default::default());
    }
    out
}
