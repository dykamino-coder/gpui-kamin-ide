//! apply_box, хвостовые этапы: обрезка overflow, полосы прокрутки, ранний выход для
//! непозиционированных; края inset, избыточные края и translate.

use super::*;
use crate::style::computed::BoxStyle;
use crate::style::values::value::px_lossy_zero;
use crate::values::ValueCx;

fn box_inset(mut d: Div, c: &BoxStyle, vcx: ValueCx<'_>) -> Div {
    // §9.4.3: у относительно сдвинутой коробки с ОБОИМИ горизонтальными
    // краями один из них избыточен — «if neither is auto, one of them must be
    // ignored: for direction ltr `right`, for rtl `left`». Раскладка под нами
    // всегда берёт начальный край, поэтому при rtl левый край снимается здесь.
    let set = |l: Option<Len>| matches!(l, Some(x) if x != Len::Auto);
    // У АБСОЛЮТНОЙ коробки то же правило §10.3.7: избыточен один из краёв,
    // и при rtl это левый. Но избыток возникает, только когда заданы все три
    // величины — при `width: auto` края решают ширину, и отбрасывать нечего.
    let over = match c.reset_positioned.position {
        Some(Position::Relative) => true,
        Some(Position::Absolute) | Some(Position::Fixed) => set(c.reset_box_layout.width),
        _ => false,
    };
    // В ВЕРТИКАЛЬНОМ содержащем блоке оси меняются ролями
    // (css-writing-modes-4 §7.1: правила §10.3 горизонтали действуют по
    // вертикали). Горизонталь — БЛОЧНАЯ ось: отбрасывается её конец (§10.6.4
    // «ignore the value for 'bottom'»), а он у `vertical-rl` слева, у
    // `vertical-lr` справа, и от `direction` не зависит. Вертикаль — СТРОЧНАЯ:
    // по §10.3.7 при `rtl` отбрасывается её конец, то есть `top` (у
    // `sideways-lr` строка идёт снизу вверх, и конец — верх уже при `ltr`).
    // Относительный сдвиг решает переопределённую ось по тем же сторонам
    // (§9.4.3 в логических осях, Blink `relative_utils.cc:71-88`):
    // `overconstrained-rel-pos-*-vrl-*`, `-rtl-*-vlr-*`.
    let vertical_cb = matches!(
        c.reset_positioned.position,
        Some(Position::Absolute) | Some(Position::Fixed) | Some(Position::Relative)
    ) && c.context.cb_wm.vertical();
    let drop_left = over
        && set(c.reset_positioned.inset.left)
        && set(c.reset_positioned.inset.right)
        && if vertical_cb {
            c.context.cb_wm.block_rl()
        } else {
            c.context.cb_wm.rtl()
        };
    // У относительного сдвига переопределение от размера не зависит (`over`
    // для него всегда истинно) — только у абсолюта нужен `height`.
    let drop_top = vertical_cb
        && (c.reset_positioned.position == Some(Position::Relative)
            || set(c.reset_box_layout.height))
        && set(c.reset_positioned.inset.top)
        && set(c.reset_positioned.inset.bottom)
        && c.context.cb_wm.rtl() != c.context.cb_wm.sideways_lr();
    for (val, f) in [
        (
            if drop_top {
                None
            } else {
                c.reset_positioned.inset.top
            },
            0u8,
        ),
        (c.reset_positioned.inset.right, 1),
        (c.reset_positioned.inset.bottom, 2),
        (
            if drop_left {
                None
            } else {
                c.reset_positioned.inset.left
            },
            3,
        ),
    ] {
        let Some(l) = val else { continue };
        if l == Len::Auto {
            continue;
        }
        // Доля края по оси БЛОКА у относительно сдвинутой коробки считается
        // от высоты содержащего блока, а когда та не задана — край
        // вычисляется в `auto`, то есть в ноль (CSS2 §9.3.2: «If the height
        // of the containing block is not specified explicitly … the value
        // computes to auto»; Blink `relative_utils.cc::ResolveInset` отдаёт
        // `nullopt` при неопределённом размере).
        if inset_percent::is_auto(c, l, f, vcx) {
            continue;
        }
        let g = len_to_gpui(l, vcx);
        d = match f {
            0 => d.top(g),
            1 => d.right(g),
            2 => d.bottom(g),
            _ => d.left(g),
        };
    }

    // `translate` двигает элемент ВИЗУАЛЬНО, не трогая раскладку. Считается
    // ПОСЛЕ краёв и складывается с ними: раньше цикл краёв затирал сдвиг, и
    // у абсолютного элемента с `left` он пропадал.
    if let Some((x, y)) = c.reset_transforms.translate {
        let shift = |base: Option<Len>, delta: Len| -> Option<Len> {
            match (base, delta) {
                (Some(Len::Px(b)), Len::Px(v)) => Some(Len::Px(b + v)),
                (None, Len::Px(v)) if v != 0.0 => Some(Len::Px(v)),
                (base, _) => base,
            }
        };
        if c.reset_positioned.position.is_none() {
            d = d.relative();
        }
        if let Some(l) = shift(c.reset_positioned.inset.left, x) {
            d = d.left(len_to_gpui(l, vcx));
        }
        if let Some(t) = shift(c.reset_positioned.inset.top, y) {
            d = d.top(len_to_gpui(t, vcx));
        }
    }

    d
}

pub(super) fn box_overflow(mut d: Div, c: &BoxStyle, vcx: ValueCx<'_>) -> Div {
    // Обрезка — ДО разбора краёв: ниже стоит ранний выход для непозиционированных,
    // и всё, что после него, у обычного блока не выполнялось вовсе. Из-за этого
    // `overflow: hidden` не обрезал ничего (проверено пробой: коробка с ним и
    // без него рисовались одинаково).
    //
    // Прокрутка: в GPUI скролл требует своего состояния и обработчика, поэтому
    // на уровне стиля выражается только обрезка. Прокручиваемый контейнер
    // собирается вызывающим (см. доку, раздел «Прокрутка»).
    // Обрезка с ПОЛЕМ снимается с коробки: раскладка режет ровно по её краю,
    // а поле требует резать дальше наружу. Маску ставит свой слой
    // (`paint::effects::corner_clip`), его заводит сборщик дерева.
    // `border-shape`: переполнение режет ВНУТРЕННИЙ контур фигуры
    // (css-borders-4 §border-shape-overflow-interaction) — маска группы
    // (`render::grouped`), а не прямоугольник padding-box: тот срезал бы и
    // кольцо рамки (абсолютный слой с выносом), и углы фигуры шире него
    // (border-shape-overflow-child-clip, -replaced-img/-iframe).
    let shaped = c.reset_border.border_shape.is_some()
        || crate::paint::effects::corner_clip::insets(c, vcx).is_some();
    if !shaped
        && (c.reset_box_layout.overflow_x == Some(Overflow::Hidden)
            || c.reset_box_layout.overflow_x == Some(Overflow::Scroll))
    {
        d = d.overflow_x_hidden();
    }
    if !shaped
        && (c.reset_box_layout.overflow_y == Some(Overflow::Hidden)
            || c.reset_box_layout.overflow_y == Some(Overflow::Scroll))
    {
        d = d.overflow_y_hidden();
    }
    // `clip` режет краску, но НЕ создаёт скролл-контейнер: авто-минимум
    // flex/grid-элемента остаётся по содержимому — у gpui/taffy для этого
    // отдельный вариант (CSSWG #7714; min-size-auto-overflow-clip).
    if !shaped && c.reset_box_layout.overflow_x == Some(Overflow::Clip) {
        d.style().overflow.x = Some(gpui::Overflow::Clip);
    }
    if !shaped && c.reset_box_layout.overflow_y == Some(Overflow::Clip) {
        d.style().overflow.y = Some(gpui::Overflow::Clip);
    }
    // Поле обрезки: край отодвигается от коробки отсчёта (css-overflow-3 §5).
    // Сдвиг несёт РОДНАЯ маска (патч GPUI): рамка и фон самой коробки
    // рисуются вне маски, режется только содержимое — обёртка снаружи резала
    // и рамку.
    // У СКРОЛЛЕРА (`hidden`/`scroll`) коробка `border-box` игнорируется
    // ВМЕСТЕ со сдвигом (css-overflow-3 §overflow-clip-margin; названия
    // `overflow-clip-margin-021/022`: «border-box is ignored on a scroller,
    // including the offset»): край остаётся на padding-box. `content-box` и
    // отрицательный сдвиг у скроллера действуют — `-018/-019/-020` зелёные.
    let scroller = matches!(
        c.reset_box_layout.overflow_x,
        Some(Overflow::Hidden) | Some(Overflow::Scroll)
    ) || matches!(
        c.reset_box_layout.overflow_y,
        Some(Overflow::Hidden) | Some(Overflow::Scroll)
    );
    if let Some(m) = c.reset_mask.clip_margin.filter(|_| {
        !(scroller
            && (c.reset_mask.clip_margin_box == Some(2)
                || c.reset_context.contain_paint == Some(true)))
    }) {
        let side = px_lossy_zero;
        let border = c.borders();
        let b = [
            side(border.top),
            side(border.right),
            side(border.bottom),
            side(border.left),
        ];
        let pd = [
            side(c.reset_box_layout.padding.top),
            side(c.reset_box_layout.padding.right),
            side(c.reset_box_layout.padding.bottom),
            side(c.reset_box_layout.padding.left),
        ];
        let arr = match c.reset_mask.clip_margin_box {
            Some(2) => [b[0] + m, b[1] + m, b[2] + m, b[3] + m],
            Some(0) => [m - pd[0], m - pd[1], m - pd[2], m - pd[3]],
            _ => [m; 4],
        };
        d.style().overflow_clip_offset = Some(arr);
    }
    d = crate::interactive::scrollbar_gutter::apply(d, c, vcx);
    // Края двигают только позиционированный элемент. У обычного (`static`)
    // браузер их игнорирует, а мы сдвигали — блок с `top` в потоке уезжал.
    // `translate` (css-transforms-2 §individual-transforms) действует и на
    // СТАТИКЕ: он визуальный, как `transform`, и от `position` не зависит.
    // Ранний выход стоял ПЕРЕД блоком сдвига, поэтому ветка
    // `if c.position.is_none() { d.relative() }` была недостижима.
    if !matches!(
        c.reset_positioned.position,
        Some(Position::Relative) | Some(Position::Absolute) | Some(Position::Fixed)
    ) {
        return static_shift(d, c);
    }
    crate::interactive::scrollbar_gutter::positioned::apply(box_inset(d, c, vcx), c, vcx)
}

/// The shift of an in-flow box from its place in the layout: the relative
/// offset (CSS 2.1 §9.4.3) or that of a box that is not positioned.
pub(crate) fn visual_shift(d: Div, c: &BoxStyle, vcx: ValueCx<'_>) -> Div {
    if c.reset_positioned.position == Some(Position::Relative) {
        return box_inset(d, c, vcx);
    }
    static_shift(d, c)
}

/// The visual shift of a box that is not positioned: `translate`
/// (css-transforms-2 §individual-transforms) plus a pure px `transform`
/// shift folded into it (`Computed::folded_shift`); the transform wrapper
/// then leaves its matrix alone.
fn static_shift(mut d: Div, c: &BoxStyle) -> Div {
    // Чистый px-сдвиг `transform` складывается сюда же
    // (`Computed::folded_shift`); матрицу обёртки он тогда не трогает.
    let folded = c.folded_shift();
    if c.reset_transforms.translate.is_some() || folded.is_some() {
        let px_of = |l: Len| match l {
            Len::Px(v) => v,
            _ => 0.0,
        };
        let (mut dx, mut dy) = c
            .reset_transforms
            .translate
            .map_or((0.0, 0.0), |(x, y)| (px_of(x), px_of(y)));
        if let Some((fx, fy)) = folded {
            dx += fx;
            dy += fy;
        }
        if dx != 0.0 || dy != 0.0 {
            d = d.relative();
            if dx != 0.0 {
                d = d.left(gpui::px(dx));
            }
            if dy != 0.0 {
                d = d.top(gpui::px(dy));
            }
        }
    }
    d
}
