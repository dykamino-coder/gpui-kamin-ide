//! Проба и место заместителя (spot_probe, spot_place).

use super::super::SpotCell;
use super::LatePlace;
use crate::hooks::IntoHooked;
use crate::layout::positioned::spot_geometry;
use gpui::{AnyElement, IntoElement, ParentElement, Styled};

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

/// Заместитель в конце списка: рисуется последним, но встаёт туда, где стояла
/// распорка. Сдвиг считается прямо в подготовке кадра — распорка идёт раньше
/// по списку детей, поэтому её место к этому моменту уже известно.
pub(crate) fn spot_place(spot: SpotCell, child: AnyElement) -> AnyElement {
    // Ряд, а не столбец: у абсолютного элемента ширина «по содержимому»
    // (CSS 2.1 §10.3.7), а ребёнок столбца растягивался бы во всю ширину
    // родителя — при письме справа налево содержимое такой коробки уезжало за
    // её край на всю эту ширину.
    let now = spot.get();
    // A block-level box placed by layout at its block strut (`source::static_source`) is a
    // direct child of the layer's owner: that box's padding box is the containing block the
    // insets, percentages and the static-position rectangle resolve against (css-position-3
    // §2.1), and no wrapper of its own may stand in for it.
    if now.block_strut && now.next_line.is_none() {
        return LatePlace { child, spot }.hooked();
    }
    // Спан с СОБСТВЕННЫМ вертикальным письмом в горизонтальном содержащем
    // блоке и с заданной осью: нулевая обёртка вставала после абзаца и сама
    // становилась точкой отсчёта (`abs-pos-non-replaced-vlr-121`: зелёный
    // на y = 0 при эталоне 160). Голый заместитель считает сдвиг от дырки
    // щупа сам; `!vertical` обязателен — вертикальные классы с обёрткой
    // зелёные (`vlr-087`, `vlr-119`).
    // Снятие `own_vertical` целиком чинит `abs-pos-non-replaced-v*`, но
    // ломает `absolute-replaced-height-012/019/026/033`: абсолютный
    // `<iframe>` с процентной высотой — ЗАМЕЩАЕМЫЙ, у него §10.6.2, а не
    // §10.6.4. Признак содержащего блока (`ortho_limit`) различителем не
    // годится — он истинен в обоих случаях; разводит именно замещаемость.
    // Auto insets select a static position, not a different containing block
    // (CSS Position 3 §2.1/§3.5). Ordinary abspos percentages still resolve
    // against that block; the zero-height wrapper would resolve height to zero.
    if !now.vertical
        && ((now.fixed_axes != (false, false) && (now.own_vertical || !now.replaced))
            || (now.preserve_cb_geometry && !now.replaced))
    {
        return LatePlace { child, spot }.hooked();
    }
    // При вертикальном письме поток строк идёт поперёк: распорка тянется по
    // высоте, а не по ширине, иначе она уводила бы содержимое вниз. Ветка
    // нужна только позиции В СТРОКЕ (next_line): блочный заместитель без неё
    // стоит в горизонтальном потоке блоков и с вертикальной обёрткой уезжал
    // за край ячейки.
    let vertical_flow = now.vertical && now.next_line.is_some();
    // Блочный заместитель в вертикальном письме: контейнер — ряд, любая
    // распорка с размером двигала бы соседей. Обёртка нулевая, положение
    // целиком считает сдвиг заместителя (LatePlace).
    if now.vertical && now.next_line.is_none() {
        let mut wrap = gpui::div().w_0().h_0().flex_shrink_0();
        wrap.style().no_inline_block_baseline = Some(true);
        return wrap
            .child(LatePlace { child, spot }.into_hooked())
            .into_any_element();
    }
    let mut wrap = if vertical_flow {
        // Распорка НУЛЕВАЯ и по строчной оси тоже: при вертикальном письме
        // `h_full` отдавал контейнеру ДО-ПОВОРОТНУЮ высоту, равную
        // собственной ширине абсолюта, и коробка контейнера росла ровно на
        // неё (на голой пробе: рамка 122.4 CSS против 42.4 у
        // эталона, излишек 80 = ширина абсолюта). Место абсолюта считает
        // сдвиг (`LatePlace`), распорке размер не нужен.
        gpui::div().h_0().w_0().flex_shrink_0().flex().flex_col()
    } else {
        gpui::div().w_full().h_0().flex_shrink_0().flex().flex_row()
    };
    wrap = wrap.items_start();
    // The carrier holds an out-of-flow box: it is not a line box and must not
    // give its block container a baseline (CSS 2.1 §10.8.1: an inline-block
    // without in-flow line boxes aligns by its bottom margin edge; Blink
    // never propagates baselines from OOF children). As a flex row it would
    // synthesize one from its item (`align-self-static-position-001-ref`:
    // the first inline-block dropped a whole line).
    wrap.style().no_inline_block_baseline = Some(true);
    // Начало строчной оси — правый край: при письме справа налево в
    // горизонтальном режиме и при vertical-rl (блочный поток идёт от правого
    // края, css-writing-modes §block-flow). У vertical-lr `direction`
    // строчную ось держит вертикальной, горизонталь остаётся левой.
    // Проверено: якорь по `direction` и в вертикальном письме
    // (css-writing-modes-4 §7.1: `direction` ведёт строчную ось) плюс
    // rtl-ветки `LatePlace` с отражением по y для вертикального контейнера
    // ничего не меняют — класс «rtl в вертикальном письме» держится не на
    // якоре, а на статической точке rtl-строки.
    let anchor_end = if now.vertical {
        now.vertical_rl
    } else {
        now.rtl
    };
    wrap = if anchor_end {
        wrap.justify_end()
    } else {
        wrap.justify_start()
    };
    wrap.child(LatePlace { child, spot }.into_hooked())
        .into_any_element()
}
