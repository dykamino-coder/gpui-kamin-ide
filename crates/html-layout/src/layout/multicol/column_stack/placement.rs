//! Место колонки стопки: линия колонок и номер в ней.

use super::ColumnStack;

impl ColumnStack {
    /// Колонка `col` стоит в линии `col / count`: ряды с переносом либо линии
    /// между спаннерами без переполняющих колонок (`discard`).
    pub(crate) fn wraps(&self) -> bool {
        self.rows.is_some_and(|r| r.wrap) || self.discard
    }

    /// Где стоит колонка `col`: номер в линии и смещение линии. Без рядов и
    /// при `nowrap` колонки идут вбок сплошь (переполняющие — за край).
    pub(crate) fn place(&self, col: usize) -> (usize, f32) {
        if self.wraps() {
            let lines = self.lines_plan.borrow();
            (
                col % self.count,
                lines.get(col / self.count).map_or(0.0, |l| l.0),
            )
        } else {
            (col, 0.0)
        }
    }

    /// How far the columns of `plan` reach along the inline axis from the
    /// stack's start, the overflow columns included: the stack's scrollable
    /// overflow on that axis (css-multicol-1 §8.2, «columns that overflow
    /// the multi-column container in the inline direction»).
    pub(crate) fn inline_reach(&self, plan: &crate::layout::fragment::plan::Plan) -> f32 {
        let n = plan
            .into_iter()
            .map(|f| self.place(f.col).0 + 1)
            .max()
            .unwrap_or(0);
        if n == 0 {
            return 0.0;
        }
        n as f32 * self.col_w.get() + (n - 1) as f32 * self.gap
    }

    /// The balanced height of `kids` and the inline reach of its columns,
    /// without baselines (`Recipe::measure` for a stack measured whole).
    pub(crate) fn balanced_extent(
        &self,
        kids: &[crate::layout::fragment::types::Kid],
    ) -> crate::layout::multicol::spanner::RowExtent {
        let (height, _, plan, _) = self.balance(kids);
        (height, None, None, self.inline_reach(&plan))
    }
}
