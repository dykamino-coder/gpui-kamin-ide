//! Распорки роста по РАЗЛОЖЕННОЙ копии ребёнка стопки (css-break-3 §box-splitting: у
//! непоследнего фрагмента коробка дотягивается до конца фрагментаинера; Blink
//! `FinishFragmentation`). Точку роста даёт план укладки по измеренным точкам разрыва
//! (`ColumnStack::grow_points`), коробку, перед которой встаёт распорка, — разложенные
//! border box блочной стопки (`BlockBox::pushed_at`), ряд сетки — её разложенные дорожки
//! (перенос ряда — рост решателя после дорожки, `Watched::grow_grid_row`), а новую высоту и
//! точки разрыва — повторная раскладка копии, собранной заново из правленого дерева
//! (`Regrow::build`).

use super::cell::grow_before;
use super::spacer::spacer_before_laid;
use crate::dom::Element;
use crate::layout::fragment::clone::clone_dec;
use crate::layout::fragment::flow::blocks::{
    BlockBox, Laid, Pushed, flex_tree, grid_tree, stacked_tree, table_tree,
};
use crate::layout::options::RenderOpts;
use gpui::AnyElement;

/// Сборка копии ребёнка стопки из дерева: `part` 0 — главная (с рекордером),
/// дальше — запасные; `band` отделяет повторяемую секцию от содержимого.
pub(crate) type BuildCopy = dyn Fn(&Element, usize, bool, &RenderOpts) -> AnyElement;

/// Получатель роста сохраняет идентичность даже у совпадающих границ строк.
#[derive(Clone, Debug)]
#[test_pub]
pub(crate) struct Growth {
    #[test_pub]
    pub(crate) target: Pushed,
    #[test_pub]
    pub(crate) at: f32,
    #[test_pub]
    pub(crate) amount: f32,
    #[test_pub]
    pub(crate) forced: bool,
}

impl Growth {
    pub(crate) fn at(
        scope: &BlockBox,
        laid: &Laid,
        at: f32,
        amount: f32,
        forced: bool,
    ) -> Option<Self> {
        Some(Self {
            target: scope.pushed_at(at, laid)?,
            at,
            amount,
            forced,
        })
    }
}

/// Ребёнок стопки, чьи распорки роста ставит раскладка его копии.
#[derive(Clone)]
#[test_pub]
pub(crate) struct Regrow {
    pub(crate) axis: crate::layout::fragment::types::StackAxis,
    pub(crate) source: Element,
    /// Дерево, из которого строятся копии; распорки правят его.
    #[test_pub]
    pub(crate) dom: Element,
    #[test_pub]
    pub(crate) build: std::rc::Rc<BuildCopy>,
    #[test_pub]
    pub(crate) opts: RenderOpts,
    /// Разложенная геометрия стопки по последней раскладке главной копии.
    #[test_pub]
    pub(crate) laid: Laid,
    pub(crate) floats: Vec<crate::layout::fragment::flow::FloatGeometry>,
    pub(crate) float_leads: Vec<(u64, crate::layout::fragment::flow::LinePush)>,
    /// Проход, породивший числовой снимок; не LayoutId из освобождённого дерева.
    pub(crate) space: Option<gpui::LayoutSpace>,
    /// Высота ребёнка в стопке — разложенный border box (а не мера формы):
    /// ложно, когда мера несёт дотяг внепоточных или коробка из одних флоатов
    /// обнулена (`multicol_stack_child`).
    pub(crate) laid_h: bool,
    pub(crate) watched: std::rc::Rc<crate::layout::fragment::paginate::watch::Watched>,
}

impl Regrow {
    /// Несколько потоков могут запросить один и тот же рост общей строки.
    /// Ограничение применяется один раз с наибольшим занятым местом.
    pub(crate) fn push_many(&mut self, mut grows: Vec<Growth>) -> bool {
        if !grows.is_empty() {
            self.watched.pin_flex_lines(&self.laid);
        }
        grows.sort_by(|a, b| b.at.total_cmp(&a.at));
        let mut unique: Vec<Growth> = Vec::new();
        for mut growth in grows {
            super::float_flow::retarget(&self.floats, &self.float_leads, &mut growth);
            if let Some(previous) = unique.iter_mut().find(|p| p.target == growth.target) {
                previous.amount = previous.amount.max(growth.amount);
                previous.forced |= growth.forced;
            } else {
                unique.push(growth);
            }
        }
        let mut changed = false;
        for growth in unique {
            changed |= self.push(growth.target, growth.amount, growth.forced);
        }
        changed
    }

    /// Идентичность цели берётся до правок дерева: координаты могут совпадать.
    fn push(&mut self, pushed: Pushed, grow: f32, forced: bool) -> bool {
        // Элемент flex сдвигается своим смещением (колонка — по главной оси,
        // ряд — по блочной после выравнивания), а не распоркой.
        if let Pushed::Box(id) = &pushed
            && self
                .laid
                .flexes
                .values()
                .any(|f| f.lines.iter().any(|l| l.items.contains(id)))
        {
            return self.watched.grow_flex_item(*id, grow);
        }
        if self.axis.is_vertical()
            && let Pushed::Box(id) = &pushed
        {
            return super::vertical::push(
                &mut self.dom,
                *id,
                grow,
                forced,
                self.axis,
                self.opts.cx.frame(),
            );
        }
        match pushed {
            Pushed::Float(id) => super::float_flow::raise_floor(
                &self.floats,
                &mut self.opts.frag.float_floors,
                id,
                grow,
            ),
            Pushed::Box(id) if forced => spacer_before_laid(&mut self.dom, id, grow),
            Pushed::Box(id) => grow_before(&mut self.dom, id, grow),
            Pushed::Row(row) => self.watched.grow_grid_row(row.grid, row.track, grow),
            Pushed::Flex(line) => self.watched.grow_flex_line(line.container, line.line, grow),
            Pushed::Line(line) => line.grow(grow),
        }
    }

    /// Неизменяемый рецепт: продолжения разделяют DOM, но строятся по требованию.
    pub(crate) fn builder(&self) -> std::rc::Rc<dyn Fn(usize) -> AnyElement> {
        let build = self.build.clone();
        let dom = self.dom.clone();
        let opts = self.opts.clone();
        std::rc::Rc::new(move |part| build(&dom, part, false, &opts))
    }

    /// Копии для страниц, которым пока нужен готовый набор элементов.
    pub(crate) fn rebuild(&self, spare: usize) -> (AnyElement, Vec<AnyElement>) {
        self.watched.rewind_flows();
        let build = self.builder();
        (build(0), (1..=spare).map(|part| build(part)).collect())
    }

    /// Главная и `spare` отложенных копий из правленого дерева.
    pub(crate) fn rebuild_lazy(
        &self,
        spare: usize,
    ) -> Vec<crate::layout::fragment::types::FragmentHandle> {
        use crate::layout::fragment::types::FragmentHandle;
        self.watched.rewind_flows();
        let build = self.builder();
        (0..=spare)
            .map(|part| {
                let build = build.clone();
                FragmentHandle::new(move || build(part))
            })
            .collect()
    }
}

/// Ребёнок стопки колонок, чьи распорки роста ставит раскладка копии:
/// поддерево обычных блоков, чьи точки разрыва даёт
/// раскладка главной копии (`StackChild::breaks_w`), без своего плана фрагментов
/// (`box-decoration-break: clone`) и не спаннер; каждую его коробку видит
/// рекордер блочной стопки (`stacked_tree`, таблица — рядами и ячейками,
/// `table_tree`): ряд растёт вместе с ячейкой, чья коробка ушла распоркой; у
/// поддерева с сеткой (`grid_tree`) — и ряды разложенной сетки.
pub(crate) fn measured_push(c: &Element, line_col_w: Option<f32>, col_vert: bool) -> bool {
    line_col_w.is_some()
        && if col_vert {
            crate::layout::fragment::flow::vertical_copy(c, false)
                || crate::layout::fragment::flow::vertical_copy(c, true)
        } else {
            measured_tree(c)
        }
}

/// Поддерево, чью геометрию полностью записывает раскладка копии: границы
/// блоков — рекордер блочной стопки, строки (и строки из атомарных коробок —
/// их line boxes, `flow::row_lines`) — поток строк.
pub(crate) fn measured_tree(c: &Element) -> bool {
    recorded_tree(c)
}

/// Геометрия границ блоков доступна и при атомарном содержимом их строк.
pub(crate) fn recorded_tree(c: &Element) -> bool {
    !c.marks.paginate
        && c.style.used().reset_fragmentation.column_span != Some(true)
        && clone_dec(c).is_none()
        && (stacked_tree(c) || table_tree(c) || grid_tree(c) || flex_tree(c))
}
#[cfg(test)]
mod inline_tests;
