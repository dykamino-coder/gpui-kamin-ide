//! Detailed content baseline metadata for fragmentation without changing native first/last APIs.

use super::*;

impl Window {
    /// KaminIDE patch: первая baseline содержимого завершённого border box, без замера.
    pub fn first_content_baseline(&self, layout: LayoutId, axis: crate::Axis) -> Option<Pixels> {
        self.solved_read(layout, crate::solved::Read::FirstContentBaseline, axis as u64, || {
            self.layout_engine.as_ref()?.first_content_baseline(layout, axis, self.scale_factor())
        })
    }

    /// KaminIDE patch: the single in-flow item of a laid-out baseline row and the baseline the
    /// row aligns it by, read from the item's stored layout output (no probe sibling, no extra
    /// layout pass). `None` when the row has no in-flow item.
    pub fn row_item_baseline(&self, row: LayoutId) -> Option<crate::RowItemBaseline> {
        self.solved_read(row, crate::solved::Read::RowItemBaseline, 0, || {
            self.layout_engine.as_ref()?.row_item_baseline(row, self.scale_factor())
        })
    }

    /// Measure content with the actual containing block and native resolved padding/border.
    /// The callback returns content geometry; native layout adds the supplied edges exactly once.
    pub fn request_measured_layout_with_box<M: Into<crate::MeasuredContent>>(
        &mut self,
        style: Style,
        mut measure: impl FnMut(
            Size<Option<Pixels>>, Size<AvailableSpace>, crate::MeasuredBox, &mut Window, &mut App,
        ) -> M + 'static,
    ) -> LayoutId {
        self.invalidator.debug_assert_prepaint();
        if let Some(id) = self.solved_stub(&[], true) {
            return id;
        }
        let rem_size = self.rem_size();
        let scale_factor = self.scale_factor();
        let scope = self.measure_scope();
        let id = self.layout_engine.as_mut().unwrap().request_measured_layout_with_box(
            style, rem_size, scale_factor,
            move |known, available, geometry, window, cx| scope.enter(window, |window| {
                measure(known, available, geometry, window, cx).into()
            }),
        );
        self.solved_note(id, true)
    }

    /// KaminIDE patch: measure content with a host measure (`CompactMeasure`), which
    /// `keep_retained_measures` may replace by its compacted form.
    pub fn request_measured_layout_with_measure(&mut self, style: Style, measure: impl crate::CompactMeasure) -> LayoutId {
        self.invalidator.debug_assert_prepaint();
        if let Some(id) = self.solved_stub(&[], true) {
            return id;
        }
        let rem_size = self.rem_size();
        let scale_factor = self.scale_factor();
        let scope = self.measure_scope();
        let id = self.layout_engine.as_mut().unwrap().request_measured_layout_with_measure(
            style, rem_size, scale_factor, Scoped { scope, inner: measure, fit: None },
        );
        self.solved_note(id, true)
    }

    /// The completed child contribution, relative to its normal border-box origin.
    /// Clipping and containment follow native layout; relative positioning is retained.
    pub fn layout_overflow_contribution(&self, layout: LayoutId) -> Bounds<Pixels> {
        self.solved_read(layout, crate::solved::Read::OverflowContribution, 0, || {
            self.layout_engine.as_ref().unwrap()
                .overflow_contribution(layout, self.scale_factor())
        })
    }

    /// KaminIDE patch: compute the percentages of a child of a layout node from
    /// the inline size of its containing block (see
    /// `TaffyLayoutEngine::resolve_child_percentages`). The next
    /// `compute_layout` of that tree uses the new sizes.
    pub fn resolve_layout_child_percentages(
        &mut self,
        parent: LayoutId,
        index: usize,
        basis: Pixels,
    ) -> bool {
        let scale_factor = self.scale_factor();
        let read = crate::solved::Read::ResolveChild;
        let args = ((index as u64) << 32) | u64::from(basis.0.to_bits());
        if let Some(stub) = parent.stub_index() {
            return self.solved_answer(stub, read, args).unwrap_or(false);
        }
        let engine = self.layout_engine.as_mut().unwrap();
        let resolved = engine.resolve_child_percentages(parent, index, basis, scale_factor);
        self.solved_keep(parent, read, args, &resolved);
        resolved
    }

    /// Copy a subtree for independent measurement during the current layout phase.
    /// A served stub has no subtree to copy: the copy is empty, and measuring
    /// it is a miss.
    pub fn snapshot_layout_measurement(&self, layout_id: LayoutId) -> crate::LayoutMeasurement {
        if let Some(index) = layout_id.stub_index() {
            let what = self.solved.borrow().as_ref().map_or_else(String::new, |s| s.describe(index));
            return crate::LayoutMeasurement::served(self.scale_factor(), what);
        }
        self.layout_engine
            .as_ref()
            .unwrap()
            .snapshot_measurement(layout_id, self.scale_factor())
    }

    /// Measure content and expose every actual line baseline for visible-fragment consumers.
    pub fn request_measured_layout_with_line_baselines(
        &mut self,
        style: Style,
        mut measure: impl FnMut(
            Size<Option<Pixels>>,
            Size<AvailableSpace>,
            &mut Window,
            &mut App,
        ) -> (Size<Pixels>, Option<Pixels>, Option<Pixels>, Vec<Pixels>)
        + 'static,
    ) -> LayoutId {
        self.invalidator.debug_assert_prepaint();
        if let Some(id) = self.solved_stub(&[], true) {
            return id;
        }
        let rem_size = self.rem_size();
        let scale_factor = self.scale_factor();
        let scope = self.measure_scope();
        let id = self.layout_engine
            .as_mut()
            .unwrap()
            .request_measured_layout_with_line_baselines(style, rem_size, scale_factor, move |known, available, window, cx| {
                scope.enter(window, |window| measure(known, available, window, cx))
            });
        self.solved_note(id, true)
    }

    /// Measure actual first/last content baselines on both physical axes.
    pub fn request_measured_layout_with_physical_baselines(
        &mut self,
        style: Style,
        mut measure: impl FnMut(
            Size<Option<Pixels>>, Size<AvailableSpace>, &mut Window, &mut App,
        ) -> crate::MeasuredContent + 'static,
    ) -> LayoutId {
        self.invalidator.debug_assert_prepaint();
        if let Some(id) = self.solved_stub(&[], true) {
            return id;
        }
        let rem_size = self.rem_size();
        let scale_factor = self.scale_factor();
        let scope = self.measure_scope();
        let id = self.layout_engine.as_mut().unwrap()
            .request_measured_layout_with_physical_baselines(style, rem_size, scale_factor, move |known, available, window, cx| {
                scope.enter(window, |window| measure(known, available, window, cx))
            });
        self.solved_note(id, true)
    }

}

/// KaminIDE patch: a host measure run in the text style scope of its request.
struct Scoped<M> {
    scope: super::text_style_scope::MeasureScope,
    inner: M,
    /// The line fit of the leaf's last performed layout (`Measure::line_fit`).
    fit: Option<crate::LineFit>,
}

impl<M: crate::CompactMeasure> crate::Measure for Scoped<M> {
    fn measure(
        &mut self,
        known: Size<Option<Pixels>>,
        available: Size<AvailableSpace>,
        geometry: crate::MeasuredBox,
        window: &mut Window,
        cx: &mut App,
    ) -> crate::MeasuredContent {
        let inner = &mut self.inner;
        self.scope.enter(window, |window| inner.measure(known, available, geometry, window, cx))
    }

    fn compacted(&mut self) -> Option<Box<dyn crate::Measure>> {
        let inner = self.inner.compact()?;
        Some(Box::new(Scoped { scope: self.scope.clone(), inner, fit: self.fit }))
    }

    fn prepare(&mut self) {
        self.inner.prepare();
    }

    fn performed(&mut self, measured: &crate::MeasuredContent) {
        self.fit = measured.line_fit;
    }

    fn line_fit(&self) -> Option<crate::LineFit> {
        self.fit
    }
}