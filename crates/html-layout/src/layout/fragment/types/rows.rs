//! Строки и дети фрагментированного потока: Kid, Par, Frag, внутренние размеры и ряды.

use super::RepeatGeom;

/// Мера ребёнка для укладки колонок.
#[derive(Clone, Debug, Default)]
#[test_pub(
    item,
    fields(monolith, avoid, solid, force_before, keep, line_keep, table_rows)
)]
pub(crate) struct Kid {
    pub h: f32,
    pub mt: f32,
    pub mb: f32,
    pub(crate) monolith: bool,
    pub cuts: Vec<(f32, f32)>,
    pub(crate) force_before: bool,
    pub(crate) force_after: bool,
    /// css-break-4 §4.3 правило 1 — см. `StackChild::avoid_before`. Стопка
    /// СТРАНИЦ ставит сюда `false`: правило 1 в печати пока не применяется.
    pub(crate) avoid_before: bool,
    pub(crate) avoid_after: bool,
    pub forced: Vec<f32>,
    pub(crate) solid: Vec<(f32, f32)>,
    /// Декорации делимых коробок: при исчерпании точек разрыва их режут,
    /// а не принимают за монолит, переполняющий пустой фрагментаинер (§4.4).
    pub(crate) decorations: Vec<(f32, f32)>,
    /// Минимальная высота параллельных float, без запрета разрыва normal flow.
    pub(crate) float_min: f32,
    /// Диапазоны запрета на границах (`break-*: avoid`), достижимые только
    /// переносом: разрыв, уведённый монолитом к концу диапазона, уходит к его
    /// началу, если оно в том же фрагментаинере (Blink ищет вверх границу без
    /// запрета, пока её смещение во фрагменте положительно). Край
    /// фрагментаинера внутри диапазона сам разрыв не двигает.
    pub(crate) avoid: Vec<(f32, f32)>,
    /// Пожелания break-inside: avoid: перенос до начала, с пустого фрагмента допускается разрыв.
    pub(crate) keep: Vec<(f32, f32)>,
    /// Orphans/widows line groups among `keep`: the balancer keeps them whole.
    pub(crate) line_keep: Vec<(f32, f32)>,
    /// Ряды таблиц, которые при выполненном условии фрагментаинера не рвутся
    /// (`RowKeep`, css-tables-3 §breaking-rules).
    pub(crate) table_rows: Vec<super::RowKeep>,
    pub span: bool,
    /// Низ параллельного потока от верха коробки (`StackChild::over`); `h`,
    /// когда потока нет.
    pub over: f32,
    /// `box-decoration-break: clone` — блочное украшение `(верх, низ)`,
    /// повторяемое в КАЖДОМ фрагменте (css-break-4 §break-decoration).
    /// `None` — `slice`, прежний путь до последней строки.
    pub(crate) clone_dec: Option<(f32, f32)>,
    /// `clone` у коробки с ЗАДАННЫМ border-box блочным размером: фрагменты
    /// делят этот размер, повторённые края его не растят (Blink
    /// `UpdateBorderPaddingForClonedBoxDecorations` множит края на число
    /// фрагментов в разрешении размера; `grid_layout_algorithm.cc`: «a fixed
    /// block-size item can grow if box decorations are cloned (as long as
    /// box-sizing is content-box)»).
    pub(crate) clone_fixed: bool,
    /// См. `StackChild::overflow_top`; у страниц — `false`.
    pub(crate) overflow_top: bool,
    /// Повтор секций таблицы (`RepeatGeom`): место шапки сверху у
    /// фрагмента-продолжения и подвала снизу у непоследнего; нули — нет.
    pub repeat: RepeatGeom,
    /// Параллельный поток (`Par`); `Par::default()` — обычный ребёнок.
    pub(crate) par: Par,
}

/// Строки многострочного КОЛОНОЧНОГО flex-контейнера — параллельные потоки
/// (Blink `flex_layout_algorithm.cc:2096-2120`: свой `FlexColumnBreakInfo` на
/// строку, `:2504-2515` — разрыв элемента уводит к следующей строке, а не
/// рвёт контейнер). Контейнер раскрыт в стопке на элементы
/// (параллельные потоки фрагментации): строка — подряд идущие дети с общим началом
/// группы, каждая следующая строка укладывается С ТОГО ЖЕ места, что первая,
/// а за группой курсор встаёт на самый дальний конец строки. Поля элементов
/// не схлопываются (css-flexbox-1 §4.2).
#[derive(Clone, Copy, Default, Debug)]
#[test_pub]
pub(crate) struct Par {
    /// Номер группы (контейнера); 0 — не в группе.
    pub group: u32,
    /// Первый ребёнок группы / первый ребёнок строки / последний ребёнок группы.
    pub(crate) group_start: bool,
    pub(crate) line_start: bool,
    pub(crate) group_end: bool,
    /// Сдвиг строки по оси x от края колонки.
    pub dx: f32,
    /// Монолит только из-за `break-inside: avoid`: это пожелание (css-break-4
    /// §4.4), и элемент выше целого фрагментаинера с его верха рвётся как
    /// обычный, а не с верха переносится (Blink: avoid лишь снижает
    /// привлекательность разрыва; `multi-line-column-flex-fragmentation-017`:
    /// элементы 250/200 при колонке 100). Не с верха — переносится целиком.
    pub(crate) avoid_only: bool,
    /// Плавающая коробка во всю ширину колонки, поставленная в стопку блоком
    /// (`render::generic_box::multicol`, `full_float`). Перенесённая в следующую колонку, она не
    /// уводит за собой поток: следующие коробки продолжают остаток текущей
    /// колонки, а в колонке флоата встают под ним (css-break-3 §4: флоат —
    /// своя фрагментируемая коробка; Blink кладёт флоат в следующий
    /// фрагментаинер, а соседа-BFC — в возможность размещения под ним;
    /// `css-break/float-005…008`).
    pub float: bool,
    /// Коробка с `clear`: встаёт под перенесённым флоатом, а не в остаток
    /// колонки перед ним (CSS 2.1 §9.5.2). Следующий флоат — тоже: его верх
    /// не выше верха предыдущего (§9.5.1 п.5).
    pub(crate) clears: bool,
    /// Копия с `direction: rtl` под ltr-многоколоночником: корень раскладки
    /// taffy прижимает rtl-коробку к правому краю доступной ширины (так ведёт
    /// себя начальный содержащий блок), а её содержащий блок — колонка ltr.
    pub(crate) rtl_root_in_ltr: bool,
}

/// Кусок ребёнка в колонке: чей он, какая по счёту копия, в какой колонке
/// стоит, на сколько отступает от её верха, какая часть содержимого видна
/// (`from` — от собственного верха ребёнка) и какой она высоты.
#[derive(Clone, Copy)]
#[test_pub(item, fields(kid, copy, col, y, from, h, head, foot))]
pub(crate) struct Frag {
    pub(crate) kid: usize,
    pub(crate) copy: usize,
    pub(crate) col: usize,
    pub(crate) y: f32,
    pub(crate) from: f32,
    pub(crate) h: f32,
    /// Полосы повтора таблицы (`Repeat`): шапка над `y` и подвал под `y + h`;
    /// `y`/`h` — по-прежнему само содержимое среза.
    pub(crate) head: f32,
    pub(crate) foot: f32,
}

/// Колонки многоколоночного потока для БЛОЧНЫХ детей с известными
/// высотами (css-multicol §7.4 + css-break): жадная укладка сверху вниз,
/// балансировка «оценка + добавка на минимальный недолаз» (как в blink
/// ResolveColumnAutoBlockSize), монолиты уходят в следующую колонку
/// целиком. Разрез ДЕТЕЙ (строк/рамок) — следующая фаза.
///
/// Разрез ребёнка по краю колонки (копия элемента на колонку в `StackChild`,
/// подъём копии на срез, маска `with_content_mask` — вид `slice` из
/// css-break-3 §4) ОТДЕЛЬНЫМ шагом не брать: мнимый выигрыш даёт маска,
/// прячущая переполнение у НЕразрезанных детей (`overflow-clip-004`,
/// `overflow-unsplittable-*`, `overflowing-block-003`), а сам разрез по
/// высотам детей режет посреди строки — укладка колонок СТРОК не видит.
/// Одна и та же двадцатка пар (`overflow-clip-004`,
/// `table-cell-expansion-006`, `flex-container-fragmentation-008/009`,
/// `monolithic-with-overflow` против `borders-001/002`,
/// `out-of-flow-in-multicolumn-077..080`, `table-*-paint-v*`) держится на
/// том, ЕСТЬ ЛИ у замещаемого коробка и монолит ли он, и любой частичный шаг
/// лишь перекладывает её из кармана в карман. Брать только вместе с
/// фрагментацией ПО СТРОКАМ (высота строки и её границы) и монолитами по
/// css-break-3 §4.1 — одним куском; разбор `break-inside` без разреза мёртв.
/// Ширина колонки для внутренних размеров многоколоночного контейнера:
/// `Some(w)` — `column-width` в точках, `None` — `column-width: auto`.
/// Само наличие значения означает «ширину коробки решает содержимое».
#[derive(Clone, Copy)]
pub struct Intrinsic(pub Option<f32>);

/// Ряды колонок (css-multicol-2 §column-wrap, §column-height). Blink
/// (`column_layout_algorithm.cc`): ряды — сетка с шагом `h + gap` по
/// содержимому коробки; линия колонок ставится в текущий ряд, её высота —
/// остаток ряда (`RemainingRowHeightAtOffset`), лишние колонки уходят в
/// следующий ряд (`OffsetToNextRow`). Спаннеры внутри рядов — следующий шаг.
#[derive(Clone, Copy)]
pub struct Rows {
    /// Высота ряда: `column-height`, либо высота коробки при `column-wrap:
    /// wrap` (Blink `RowHeight`); `None` — ряд не ограничен, новые ряды
    /// родятся только от принудительных разрывов
    /// (`column-wrap-no-constraints-002`).
    pub h: Option<f32>,
    /// `row-gap` между рядами (умолчание `normal` = 1em, §rg).
    pub gap: f32,
    /// `wrap` — лишние колонки в новый ряд; иначе (`nowrap` с заданным
    /// `column-height`) — вбок, за край коробки (css-multicol-1 §8.2).
    pub wrap: bool,
    /// Рядов нет — это ПОТОЛОК баланса: `h` = заданная высота коробки
    /// многоколоночника (Blink `ConstrainColumnBlockSize`: колонка не выше
    /// used block-size контейнера). Линия одна, высотой в баланс, лишние
    /// колонки — вбок.
    pub cap: bool,
    /// Блочный размер внешнего фрагментаинера, в котором многоколоночник со
    /// своими рядами вложен (`Nested`): линия колонок не пересекает его край,
    /// ряд, начатый у края, продолжается в следующем, а новый ряд начинается в
    /// этом, только если умещается целиком (Blink `ColumnLayoutAlgorithm::
    /// LayoutRows`, `ConstrainColumnBlockSize`). `None` — вложения нет.
    pub outer: Option<f32>,
}
