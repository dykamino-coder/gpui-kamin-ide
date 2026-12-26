//! Описание ребёнка измеряемого хоста полос — вход `BandFlow`: род участия в полосах
//! (`Kind`: флоат, кусок своего контекста, распорка, блок потока, вложенный блок с общими
//! полосами), поля и `clear`, построитель элемента, щупы строчного содержимого перед
//! флоатом (`lead`, `lead_base`) и содержимое вложенного блока (`Nest`).

use crate::layout::float::band_flow::{Build, Edge};
use crate::layout::float::shapes::FloatShape;
use crate::paint::coordinator::PaintKey;

/// `shape-outside` of a float as a function of its border-box size, its
/// margins (top, right, bottom, left) and the containing block width
/// (css-shapes-1 §2, §3: percentages and `shape-margin` against it).
pub(crate) type ShapeOf = std::rc::Rc<dyn Fn(f32, f32, [f32; 4], f32) -> FloatShape>;

/// Чем ребёнок хоста участвует в полосах.
#[derive(Clone, Copy, Debug)]
pub enum Kind {
    /// Флоат: сторона `-1`/`1` и `clear` из стиля; `shrink` — ширина
    /// `auto`, то есть shrink-to-fit §10.3.5.
    Float {
        side: i8,
        clear: Option<i8>,
        shrink: bool,
        /// Буквица (`initial-letter`, шаг F11): исключение у начала строки
        /// потока, а не флоат (`FloatBands::add_initial_letter`).
        letter: bool,
        /// A flex or grid container: the probe frame does not shrink it, so
        /// its shrink-to-fit inline size is set from the formula.
        own_layout: bool,
    },
    /// Коробка, флоаты НЕ перекрывающая (§9.5, последний абзац): свой
    /// контекст, таблица, атом известного размера. `table` — коробка не уже
    /// своего min-content (CSS 2.1 §17.5.2: ширина таблицы не меньше
    /// минимальной ширины ячеек), блок же со своим контекстом заполняет окно
    /// и при переполнении содержимым (§10.3.3).
    Piece { table: bool, rtl: bool },
    /// Распорка: только высота margin-box, ничего не рисует.
    Strut(f32),
    /// Блок обычного потока (свой контекст НЕ заводит): коробка идёт во всю
    /// ширину поверх флоатов, а строки в ней сужаются (§9.5: «the current
    /// and subsequent line boxes created next to the float are shortened»).
    /// Канал — `FloatBands::shapes` от верха коробки (шаг F4).
    Flow,
    /// Блок обычного потока, внутри которого есть флоаты или коробки своего
    /// контекста (шаг F7): его дети раскладываются по ОБЩИМ полосам
    /// контекста со стенками его содержимого (Servo
    /// `ContainingBlockPositionInfo`, `flow/float.rs:44-64`, и
    /// `replace_containing_block_position_info`, `:971-977`; Blink — одно
    /// `ExclusionSpace` на БФК). Сама коробка рисуется без детей высотой из
    /// плана; детей несёт `Kid::nest`.
    Nest,
}

/// Содержимое `Kind::Nest`.
#[test_pub]
pub(crate) struct Nest {
    pub kids: Vec<Kid>,
    /// Рамка плюс отступ: верх, право, низ, лево.
    pub inset: [Edge; 4],
    /// Заданная высота содержимого в точках; `None` — из детей в потоке
    /// (§10.6.3: флоаты в высоту обычного блока не входят).
    pub height: Option<f32>,
    /// Заданная ширина содержимого (точки или доля содержащего блока); `None` — на всю ширину
    /// содержащего блока (§10.3.3). `width: 0` — законный содержащий блок
    /// для флоатов (`letter-spacing-206`: `.squash {width: 0}` с дюжиной
    /// плавающих абзацев внутри).
    pub width: Option<Edge>,
}

impl Nest {
    /// Inline size of the content box, the containing block of `kids`, in a
    /// border box `border` wide inside a containing block `cb` wide.
    pub(super) fn content(&self, border: f32, cb: f32) -> f32 {
        let [_, right, _, left] = self.inset.map(|edge| edge.at(cb));
        (border - left - right).max(0.0)
    }
}

/// Applies a paint group's effects (opacity, transform, filter, mask, clip)
/// to the container holding its border box and all its descendants; the
/// second value is the inline size of the containing block.
pub(crate) type GroupWrap = std::rc::Rc<dyn Fn(gpui::Div, f32) -> gpui::AnyElement>;

/// An in-flow kid that is a paint group (a stacking context, a mask or a
/// clip): its effects wrap the box together with every descendant, the floats
/// of a `Nest` included, while those still take part in the host's exclusions
/// (CSS 2.2 §9.4.1; CSS Color 4 §opacity).
#[derive(Clone)]
pub struct Group {
    pub(crate) wrap: GroupWrap,
    pub(crate) level: Level,
}

/// Where a paint group is painted in its stacking context (CSS 2.1 Appendix E).
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Level {
    /// Step 3: a negative `z-index`, before the blocks of the host and over
    /// the background of its context.
    Under(PaintKey),
    /// Steps 8 and 9: among the positioned boxes, in the order of the keys.
    Last(PaintKey),
    /// Step 9 in the root context: a positive `z-index`, over the document.
    Lifted(i32),
}

#[test_pub(item, fields(start_open, margin_offset, lead_base, lead, pagination_offset, nest, intrinsic, flow, watched, flow_key, float_floor, cull))]
pub(crate) struct Kid {
    /// Постоянный слот узла; смена входов и dirty-путь не зависят от кадра.
    pub(crate) intrinsic: crate::dom::IntrinsicSizes,
    pub(crate) flow: Option<std::rc::Rc<crate::layout::fragment::flow::FlowMeasure>>,
    pub(crate) watched: Option<std::rc::Rc<crate::layout::fragment::paginate::watch::Watched>>,
    pub(crate) flow_key: usize,
    pub kind: Kind,
    /// Source identity for the canonical pagination recorder.
    pub node_id: u64,
    /// Independent float displacement returned by the pagination solver.
    pub(crate) pagination_offset: f32,
    /// Граница фрагмента для начала margin-box, в координатах BFC.
    pub(crate) float_floor: Option<f32>,
    /// CSS Break 3 section 4.1: an indivisible box, independent of its height.
    pub monolithic: bool,
    /// `clear` куска или блока потока (шаг F6): верх его border-box не выше
    /// низа флоатов названной стороны (§9.5.2). У флоата `clear` живёт в
    /// `Kind::Float`.
    pub clear: Option<i8>,
    /// Поля: верх, право, низ, лево.
    pub margin: [Edge; 4],
    pub build: Build,
    /// Дети `Kind::Nest`.
    pub(crate) nest: Option<Nest>,
    pub group: Option<Group>,
    /// Анонимный строчный прогон (CSS 2.1 §9.2.1.1): своей коробки у него
    /// нет, и сдвинуть его целиком — то же, что сдвинуть его строки.
    pub anon: bool,
    /// Строчное содержимое ПЕРЕД флоатом в той же строке (`layout::float::wrap`
    /// `wrap_floats`, «Hello<float>Kitty»): у флоата посреди строки — оно
    /// одно, анонимным прогоном. По его ширине план решает, остаётся ли
    /// флоат на этой строке (правило 6 §9.5.1) или уходит под неё.
    pub(crate) lead: Option<Build>,
    /// Набранное ДО последнего `<br>` перед флоатом: строка флоата
    /// начинается под ним (`Kid::lead` — только хвост после `<br>`).
    pub(crate) lead_base: Option<Build>,
    /// The preceding collapsed margin is not part of the float's own margin.
    pub(crate) margin_offset: f32,
    /// Whether this containing block permits block-start margin collapse.
    pub(crate) start_open: bool,
    /// The float's `shape-outside` line exclusion.
    pub shape: Option<ShapeOf>,
    /// `direction: rtl` of the containing block: a block narrower than it
    /// stands at its right edge (CSS 2.1 §10.3.3, over-constrained margins).
    pub rtl: bool,
    /// The kid paints only inside its box and layout overflow: no box of
    /// it has a containing block outside it (`reuse::layered::contained`).
    /// Far from the content mask it is not built (`holders`).
    pub(crate) cull: bool,
}
