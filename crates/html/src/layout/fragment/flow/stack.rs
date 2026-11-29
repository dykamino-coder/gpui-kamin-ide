//! Измеренные возможности разрыва главной копии ребёнка стопки — строки, флоаты и границы
//! блочной стопки по разложенным border box (`Watched::breaks`) — во входе колонок; полосы
//! повтора секций таблицы-ребёнка — по её разложенным секциям (`refresh_repeat`).

use crate::layout::fragment::flow::blocks::table::TableSections;
use crate::layout::fragment::types::{StackAxis, StackChild};
use gpui::{Pixels, Size, Window, point, px};
mod leaf;
pub(crate) use leaf::{fragment_leaf, fragment_leaf_with_space};
pub(crate) mod continuations;

impl StackChild {
    /// Точки разрыва ребёнка, чью высоту дала раскладка копии (`measure`):
    /// `size` — её размер, поток — до `over`.
    pub(crate) fn measure_breaks(
        &mut self,
        size: Size<Pixels>,
        axis: StackAxis,
        window: &mut Window,
    ) -> Option<TableSections> {
        let watched = self.watched.as_ref()?;
        let end = self.h.max(self.over);
        let m = copy_breaks(watched, self.regrow.as_mut(), size, end, axis, window);
        self.cuts.extend(m.cuts);
        self.forced.extend(m.forced);
        self.solid.extend(m.solid);
        self.avoid.extend(m.avoid);
        self.keep = m.keep;
        self.line_keep = m.line_keep;
        self.table_rows = m.table_rows;
        if let Some(trim) = self.line_trim {
            trim_cuts(&mut self.cuts, trim);
            let end = self.h.max(self.over);
            for ranges in [&mut self.solid, &mut self.keep, &mut self.line_keep] {
                trim_ends(ranges, trim.1, end);
            }
        }
        self.cuts
            .sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.total_cmp(&b.1)));
        self.forced.sort_by(f32::total_cmp);
        m.sections
    }

    /// Точки разрыва ребёнка, чью высоту дала мера, а копия разложена в
    /// колонку (`breaks_w`): оценочные `cuts`, `forced` и `solid` заменяются
    /// измеренными.
    pub(crate) fn replace_breaks(
        &mut self,
        size: Size<Pixels>,
        axis: StackAxis,
        window: &mut Window,
    ) -> Option<TableSections> {
        let watched = self.watched.as_ref()?;
        let end = self.h.max(self.over);
        let m = copy_breaks(watched, self.regrow.as_mut(), size, end, axis, window);
        #[cfg(feature = "wpt-harness")]
        if self.probe_pending {
            self.probe.breaks("columns.breaks", &self.cuts, &m.cuts);
            self.probe_pending = false;
        }
        self.cuts = m.cuts;
        self.forced = m.forced;
        self.solid = m.solid;
        self.avoid = m.avoid;
        self.keep = m.keep;
        self.line_keep = m.line_keep;
        self.table_rows = m.table_rows;
        if let Some(trim) = self.line_trim {
            trim_cuts(&mut self.cuts, trim);
            let end = self.h.max(self.over);
            for ranges in [&mut self.solid, &mut self.keep, &mut self.line_keep] {
                trim_ends(ranges, trim.1, end);
            }
        }
        m.sections
    }

    /// Полосы повтора таблицы-ребёнка по её разложенным секциям `sections`
    /// во фрагментаинере высотой `per` (`table_bands::repeat_spec`); без
    /// повторяемой секции повтора нет вовсе.
    pub(crate) fn refresh_repeat(&mut self, sections: Option<TableSections>, per: Option<f32>) {
        let (Some(sec), Some(per)) = (sections, per) else {
            return;
        };
        if let Some(r) = self.repeat.as_mut()
            && !r.refresh(&sec, per)
        {
            self.repeat = None;
        }
    }
}

fn copy_breaks(
    watched: &crate::layout::fragment::paginate::watch::Watched,
    regrow: Option<&mut crate::layout::fragment::push::Regrow>,
    size: Size<Pixels>,
    end: f32,
    axis: StackAxis,
    window: &mut Window,
) -> super::blocks::MeasuredBreaks {
    let origin = point(px(0.0), px(0.0));
    let Some(regrow) = regrow else {
        return watched.breaks(origin, size, end, axis, window);
    };
    let flow = watched.flow.at(origin, size, axis, window);
    regrow.floats = super::empty_floats::separate(&flow);
    regrow.float_leads = flow.float_leads.clone();
    let laid = watched
        .laid_axis(origin, size, axis, window)
        .with_flow(&flow);
    let mut blocks = watched
        .blocks()
        .map_or_else(Default::default, |blocks| blocks.breaks(end, &laid));
    watched.hold_leads(&mut blocks, &laid);
    blocks.finish(flow, end)
}

/// Точки разрыва строк со срезом `text-box-trim` (css-inline-3 §4.2; csswg-drafts#5335):
/// продолжение после разрыва — с метрики края следующей строки, кусок до разрыва — до
/// метрики края предыдущей; перед первой строкой коробки без верхнего края — точка,
/// уводящая её к верху следующей колонки уже срезанной (`text-box-trim-multicol-012`).
fn trim_cuts(cuts: &mut Vec<(f32, f32)>, (from, need, top): (f32, f32, bool)) {
    for cut in cuts.iter_mut() {
        *cut = ((cut.0 - need).max(0.0), cut.1 + from);
    }
    if from > 0.0 && top && !cuts.iter().any(|c| c.0 <= 0.0) {
        cuts.insert(0, (0.0, from));
    }
}

/// Неделимые строки и группы строк со срезом конца у разрыва кончаются на метрике
/// края своей последней строки: до разрыва им нужно меньше места.
fn trim_ends(ranges: &mut [(f32, f32)], need: f32, end: f32) {
    for r in ranges.iter_mut().filter(|r| r.1 < end - 0.01) {
        r.1 = (r.1 - need).max(r.0);
    }
}
