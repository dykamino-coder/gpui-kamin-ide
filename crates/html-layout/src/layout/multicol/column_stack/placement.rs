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

    /// How far the fragments of `plan` reach from the stack's start, (inline,
    /// block), in the stack's logical frame: each fragment stands where paint
    /// places it (`place`: its column of the line, the line's offset), so the
    /// overflow columns count (css-multicol-1 §8.2, «columns that overflow
    /// the multi-column container in the inline direction»), and so does a
    /// monolithic piece taller than its column along the block axis.
    pub(crate) fn reach(&self, plan: &crate::layout::fragment::plan::Plan) -> (f32, f32) {
        let step = self.col_w.get() + self.gap;
        plan.into_iter().fold((0.0f32, 0.0f32), |(inline, block), f| {
            let (column, line) = self.place(f.col);
            (
                inline.max(column as f32 * step + self.col_w.get()),
                block.max(line + f.y + f.h),
            )
        })
    }

    /// The balanced height of `kids` and the inline reach of its columns,
    /// without baselines (`Recipe::measure` for a stack measured whole).
    pub(crate) fn balanced_extent(
        &self,
        kids: &[crate::layout::fragment::types::Kid],
    ) -> crate::layout::multicol::spanner::RowExtent {
        let (height, _, plan, _) = self.balance(kids);
        (height, None, None, self.reach(&plan))
    }
}
