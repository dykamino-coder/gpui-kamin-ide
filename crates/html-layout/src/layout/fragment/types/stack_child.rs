//! Ребёнок стопки фрагментов (`StackChild`) и его геометрия для укладки (`Kid`).

use super::rows::Par;
use super::{Repeat, RepeatGeom};
use gpui::AnyElement;

/// Когда главная копия раскладывается ради измеренных точок разрыва.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum BreaksAt {
    /// До укладки, при известной ширине колонки (`request_column_layout`).
    Width(f32),
    /// При укладке, по ширине колонки разложенной коробки стопки
    /// (`prepaint`): до раскладки её ширину решает родитель.
    Column,
}

/// Корень clone, рисуемый записью (`stack_child::replay::clone_record`): его узел,
/// построитель копии фрагмента `part` без содержимого и такие копии по кускам плана.
pub(crate) struct CloneDeco {
    pub(crate) node: u64,
    pub(crate) build: std::rc::Rc<dyn Fn(usize) -> AnyElement>,
    pub(crate) decos: Vec<AnyElement>,
}

/// Ребёнок колонок: элемент, геометрия и схлопывающиеся поля.
#[test_pub(fields(frags, force_before, source, watched, regrow))]
#[test_pub]
pub(crate) struct StackChild {
    pub el: AnyElement,
    /// Рецепты ещё не востребованных копий; очищаются при замене дерева.
    pub(crate) fragment_builders: Vec<super::FragmentHandle>,
    /// Исходный normal-владелец OOF, независимо от вида рекордера.
    pub(crate) source: Option<u64>,
    /// Щуп статической позиции прямого OOF с этим id (`static_probes`): место его
    /// заместителя во фрагментированном потоке; второе — блочное начальное поле
    /// OOF (от края поля до border box).
    pub(crate) static_of: Option<(u64, f32)>,
    /// Первый замер сравнивается с оценкой до замены геометрии на измеренную.
    #[cfg(feature = "wpt-harness")]
    pub(crate) probe_pending: bool,
    #[cfg(feature = "wpt-harness")]
    pub(crate) probe: crate::layout::fragment::probe::diagnostics::FragmentProbes,
    /// Recorder of the main copy (`Watched::for_blocks`): measured breaks.
    pub(crate) watched: Option<std::rc::Rc<crate::layout::fragment::paginate::watch::Watched>>,
    /// Высоту и параллельный поток даёт РАСКЛАДКА копии шириной в колонку
    /// (`Some(ширина колонки)`): флоаты, внепоточные потомки и строки ребёнка
    /// выражает только она. Ставится в
    /// `request_column_layout` до укладки. BandFlow добавляет измеренные границы
    /// строк; без них ребёнок режется краем колонки.
    pub measure: Option<f32>,
    /// Раскладка главной копии в колонку, по которой точки разрыва её
    /// строк и блочной стопки (`watched`) даёт РАСКЛАДКА, а не оценка
    /// формы: высота остаётся от меры, а `cuts`, `forced` и `solid`
    /// заменяются измеренными (`flow::blocks`, `Paragraph`).
    pub(crate) breaks_w: Option<BreaksAt>,
    /// Распорки роста ставит раскладка копии (`push::Regrow`), а не оценка.
    pub(crate) regrow: Option<crate::layout::fragment::push::Regrow>,
    /// Запасные копии ТОГО ЖЕ ребёнка. Разрез между колонками рисует по
    /// копии на фрагмент: элемент GPUI рисуется ровно один раз, и показать
    /// одну коробку в двух колонках иначе нечем. Копий столько же, сколько
    /// колонок, — больше ребёнок занять не может.
    pub(crate) frags: Vec<AnyElement>,
    /// Монолит — коробка, которую нельзя разрывать (css-break-3 §4.1):
    /// `break-inside: avoid`, прокручиваемая коробка, ячейка таблицы,
    /// замещаемый элемент и сплошной строчный набор. Такая уходит в
    /// следующую колонку целиком.
    pub(crate) monolith: bool,
    /// Монолит только пока помещается в колонку заданной высоты: целый
    /// вложенный многоколоночник во внешних колонках `column-fill: auto`
    /// (`measured_nested`). Выше колонки — режется её краем; решается в
    /// `request_column_layout` по мере копии.
    pub(crate) fit_whole: bool,
    /// Точки ЗАКОННОГО разреза (css-break-3 §4.3, класс A) — границы
    /// вложенных блочных детей, рекурсивно: `(need, from)` — сколько
    /// ребёнка от верха должно уместиться до разреза и с какого смещения
    /// продолжать в следующей колонке (поле на границе усекается,
    /// css-break-3 §5.2). По возрастанию.
    pub cuts: Vec<(f32, f32)>,
    /// Принудительные разрывы (css-break-4 §3.1): перед коробкой, после неё
    /// и внутри — смещения от верха, где `break-before/after` вложенных
    /// блочных детей требуют новой колонки.
    pub(crate) force_before: bool,
    pub(crate) force_after: bool,
    /// Запрет разрыва на ГРАНИЦЕ с соседом (css-break-4 §4.3, правило 1):
    /// `break-before: avoid*` этой коробки и `break-after: avoid*`
    /// предыдущей запрещают разрез ровно в этой точке — но не внутри самих
    /// коробок (это `monolith`). С переносом по §break-propagation:
    /// значение снимается `render::edge_avoid`, как принудительное —
    /// `edge_break`.
    pub(crate) avoid_before: bool,
    pub(crate) avoid_after: bool,
    pub forced: Vec<f32>,
    /// Диапазоны, внутри которых разрыв запрещён (css-break-4 §4.1 —
    /// монолиты-потомки; рамка и отбивка самой коробки): `[a, b)` от верха.
    pub(crate) solid: Vec<(f32, f32)>,
    /// Диапазоны запрета `break-*: avoid`, достижимые только переносом
    /// (`MeasuredBreaks::avoid`, `Kid::avoid`).
    pub(crate) avoid: Vec<(f32, f32)>,
    /// Пожелания break-inside: avoid: перенос до начала, с пустого фрагмента допускается разрыв.
    pub(crate) keep: Vec<(f32, f32)>,
    /// Orphans/widows line groups among `keep` (`MeasuredBreaks::line_keep`).
    pub(crate) line_keep: Vec<(f32, f32)>,
    /// Ряды таблиц под правилом «not freely fragmentable» (`Kid::table_rows`).
    pub(crate) table_rows: Vec<super::RowKeep>,
    pub h: f32,
    pub mt: f32,
    pub mb: f32,
    /// `column-span: all` (css-multicol-1 §6): кладётся во всю ширину между
    /// линиями колонок; в стопке с рядами — по курсору Blink
    /// `LayoutSpanner` (не влез в остаток ряда — со следующего ряда).
    pub span: bool,
    /// Низ ПАРАЛЛЕЛЬНОГО потока (css-break-3 §3) от верха коробки:
    /// содержимое, переполняющее заданную высоту, продолжается в следующем
    /// фрагментаинере само по себе. Равен `h`, когда потока нет. Поток
    /// режется по нему, а шагом для СОСЕДА остаётся `h`.
    pub over: f32,
    /// Общий сдвиг `position: relative`, снятый с копии (`hoist_relative`).
    /// css-break-3 §5.5: «Fragmentation occurs before relative positioning …
    /// Such effects are applied per fragment» — сдвиг накладывается НА
    /// фрагмент, а значит двигает и его срез. Внутри копии он бы уехал из
    /// маски колонки и погас (`out-of-flow-in-multicolumn-042/045`), а у
    /// КОРНЯ копии `layout_as_root` его и вовсе не читает (проба `pm1`).
    pub rel: (f32, f32),
    /// `box-decoration-break: clone`: блочное украшение `(верх, низ)`.
    /// Взведённое поле значит, что КАЖДАЯ копия — уже готовый фрагмент своей
    /// высоты (`render.rs::clone_fragment`): её не поднимают на срез и не
    /// режут маской.
    pub(crate) clone_dec: Option<(f32, f32)>,
    /// См. `Kid::clone_fixed`.
    pub(crate) clone_fixed: bool,
    /// Срез строк `text-box-trim` у разрывов: `(начало строки после разрыва,
    /// конец строки до разрыва, точка перед первой строкой)`.
    pub line_trim: Option<(f32, f32, bool)>,
    /// Монолит-ПОТОМОК, начатый на верху колонки, переполняет её, а не режется
    /// краем (`fill_at`, `overflow_to`). Только `column-fill: auto` без рядов и
    /// только ребёнку без элементов ряда (`render::parallel_items_inside`):
    /// баланс подобрал бы высоту ниже монолита, а у ряда flex/сетки/таблицы в
    /// переполнение ушли бы соседи по ряду.
    pub(crate) overflow_top: bool,
    /// В поддереве ребёнка есть многоколоночник (`render::multicol_inside`). Внешними
    /// колонками он у нас не фрагментируется (нет Blink
    /// `is_constrained_by_outer_fragmentation_context_`,
    /// `column_layout_algorithm.cc:1743-1746`): копия — ПЛОСКИЙ рисунок его
    /// собственного баланса, и её боковой вылет выдуман. Маска такого ребёнка
    /// режет вбок по колонке, как до вылета (`multicol-nested-013/014/021`,
    /// `multicol-fill-balance-nested-000`).
    pub(crate) nested_cols: bool,
    /// Повторяемые шапка/подвал таблицы (css-tables-3 §repeated-headers; Blink
    /// `table_layout_algorithm.cc:1082-1150`). `None` — повтора нет.
    pub repeat: Option<Repeat>,
    /// Параллельный поток строки flex (`Par`).
    pub(crate) par: Par,
    /// Позиционированный ребёнок (или контекст наложения с `z-index: auto`):
    /// красится ПОСЛЕ всех непозиционированных фрагментов стопки (CSS 2.1
    /// Appendix E, шаг 8 после шагов 4–7).
    pub positioned: bool,
    /// Фон таблицы для «хвоста» непоследнего фрагмента: секции и ряды до низа
    /// фрагментаинера не тянутся, а коробка таблицы — тянется (css-break-3
    /// §box-splitting; Blink `table_layout_algorithm.cc` — фрагмент таблицы
    /// занимает остаток, `fragmentation_utils.cc:563` «Consumed block-size …
    /// is always stretched to the fragmentainers»). Хвост красится цветом фона по ширине разложенной копии.
    pub(crate) slack: Option<gpui::Hsla>,
    /// Ширина разложенной копии (для `slack`), ставится в `prepaint`.
    pub(crate) laid_w: std::cell::Cell<f32>,
    /// Куски рисует запись главной копии (`stack_child::replay::replayable`).
    pub(crate) replay: bool,
    /// В поддереве есть художники, читающие границы фрагмента (тени, плоские
    /// преобразования, фильтры): в записи они режут себя по кускам сами.
    pub(crate) effects: bool,
    /// Paginated by its own layout (`fragment::paginate`): the stack lays the
    /// copy out against the fragmentainer grid and rebuilds it with struts.
    pub paginate: Option<crate::layout::fragment::paginate::Paginate>,
    /// Геометрия копий `box-decoration-break: clone` по итоговому плану
    /// (`CloneGeom`).
    pub(crate) clone_frags: Option<CloneGeom>,
    /// Украшения фрагментов корня clone, рисуемого записью.
    pub(crate) clone_deco: Option<CloneDeco>,
    /// Построитель копии `part` (0 — главная): число копий решает план по
    /// измеренной протяжённости ребёнка, а не предварительная оценка.
    pub(crate) copier: Option<std::rc::Rc<dyn Fn(usize, bool) -> AnyElement>>,
    /// Ряды вложенного многоколоночника во внешних колонках: `(высота ряда,
    /// начало ребёнка во внешнем фрагментаинере)`.
    pub(crate) nest: Option<(f32, f32)>,
    /// Отчёт рядов вложенного многоколоночника (`Nested::first_row`).
    pub(crate) nest_report: Option<crate::layout::fragment::token::space::sequence::NestReport>,
    /// Сборка того же ребёнка в другом внешнем пространстве (`nest`): его
    /// начало решает раскладка предшествующих детей.
    pub(crate) resume: Option<ResumeChild>,
}

/// Сборка ребёнка заново в пространстве `(высота фрагментаинера, фаза)`.
pub(crate) type ResumeChild = std::rc::Rc<dyn Fn(Option<(f32, f32)>) -> StackChild>;

/// Фрагменты `clone` знают свои `(from, h)` только из итогового плана укладки:
/// мера ребёнка — раскладка всей коробки, а копия фрагмента — коробка своей
/// высоты со своими краями (css-break-3 §5.4). `None` — план коробку не
/// разрезал; иначе декорация `(верх, низ)`, `(from, h)` каждой копии и конец
/// видимого потока коробки для последнего фрагмента. План меняет геометрию —
/// копии строятся заново.
#[allow(clippy::type_complexity)]
pub(crate) type CloneGeom =
    std::rc::Rc<std::cell::RefCell<Option<((f32, f32), Vec<(f32, f32)>, f32)>>>;

impl StackChild {
    /// Геометрия ребёнка для укладки (`Kid`).
    #[test_pub]
    pub(crate) fn kid(&self) -> super::rows::Kid {
        super::rows::Kid {
            h: self.h,
            mt: self.mt,
            mb: self.mb,
            monolith: self.monolith,
            cuts: self.cuts.clone(),
            force_before: self.force_before,
            force_after: self.force_after,
            avoid_before: self.avoid_before,
            avoid_after: self.avoid_after,
            forced: self.forced.clone(),
            solid: self.solid.clone(),
            decorations: self
                .watched
                .as_ref()
                .filter(|_| self.overflow_top)
                .zip(self.regrow.as_ref())
                .map_or_else(Vec::new, |(w, r)| {
                    let mut ranges = Vec::new();
                    if let Some(b) = w.blocks() {
                        b.decorations(&r.laid, &mut ranges);
                    }
                    ranges
                }),
            float_min: self.regrow.as_ref().map_or(0.0, |r| r.float_min()),
            avoid: self.avoid.clone(),
            keep: self.keep.clone(),
            line_keep: self.line_keep.clone(),
            table_rows: self.table_rows.clone(),
            span: self.span,
            over: self.over,
            clone_dec: self.clone_dec,
            clone_fixed: self.clone_fixed,
            overflow_top: self.overflow_top,
            repeat: self
                .repeat
                .as_ref()
                .map_or(RepeatGeom::default(), |r| r.geom),
            par: self.par,
        }
    }
}
