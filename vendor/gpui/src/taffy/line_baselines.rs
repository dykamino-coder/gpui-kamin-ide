//! Keep complete content line baselines alongside the matching performed native layout.

use super::*;

impl TaffyLayoutEngine {
    pub(super) fn request_measured_layout_with_line_data(
        &mut self,
        style: Style,
        rem_size: Pixels,
        scale_factor: f32,
        mut measure: impl FnMut(
            Size<Option<Pixels>>,
            Size<AvailableSpace>,
            &mut Window,
            &mut App,
        ) -> (
            Size<Pixels>,
            Option<Pixels>,
            Option<Pixels>,
            Option<Vec<Pixels>>,
        ) + 'static,
    ) -> LayoutId {
        self.request_measured_layout_with_physical_baselines(
            style,
            rem_size,
            scale_factor,
            move |known, available, window, cx| measure(known, available, window, cx).into(),
        )
    }

    /// Measure actual content baseline coordinates on both physical axes.
    pub fn request_measured_layout_with_physical_baselines(
        &mut self,
        style: Style,
        rem_size: Pixels,
        scale_factor: f32,
        mut measure: impl FnMut(
            Size<Option<Pixels>>,
            Size<AvailableSpace>,
            &mut Window,
            &mut App,
        ) -> MeasuredContent
        + 'static,
    ) -> LayoutId {
        self.request_measured_layout_with_box(
            style,
            rem_size,
            scale_factor,
            move |known, available, _, window, cx| measure(known, available, window, cx),
        )
    }

    /// KaminIDE patch: expose the containing block and resolved edges to measured hosts.
    pub fn request_measured_layout_with_box(
        &mut self,
        style: Style,
        rem_size: Pixels,
        scale_factor: f32,
        measure: impl FnMut(
            Size<Option<Pixels>>,
            Size<AvailableSpace>,
            MeasuredBox,
            &mut Window,
            &mut App,
        ) -> MeasuredContent
        + 'static,
    ) -> LayoutId {
        self.request_boxed_measure(style, rem_size, scale_factor, Box::new(measure))
    }

    /// KaminIDE patch: a measured leaf whose measure function is a host type
    /// (`Measure`), which may later be replaced by its compacted form.
    pub fn request_measured_layout_with_measure(
        &mut self,
        style: Style,
        rem_size: Pixels,
        scale_factor: f32,
        measure: impl Measure,
    ) -> LayoutId {
        self.request_boxed_measure(style, rem_size, scale_factor, Box::new(measure))
    }

    fn request_boxed_measure(
        &mut self,
        style: Style,
        rem_size: Pixels,
        scale_factor: f32,
        measure: Box<super::MeasureFn>,
    ) -> LayoutId {
        // KaminIDE: `calc()` pairs of this style belong to this tree (`kamin_calc`).
        let taffy_style = {
            let _calc = self.taffy.calc_scope();
            style.to_taffy(rem_size, scale_factor)
        };
        let taffy_style = self.styles.share(taffy_style);
        // KaminIDE patch: measurement also supports the ordinary native stack.
        let measure = super::boxed_measure(measure);
        let mut context = Some(NodeContext {
            static_positions: Vec::new(),
            measure: std::rc::Rc::new(std::cell::RefCell::new(measure)),
            layout_lines: None,
            layout_lines_x: None,
            layout_lines_x_from_right: false,
            key_slot: crate::taffy::retained::NO_SLOT,
            keep_measure: false,
            kept: false,
            remeasured: false,
            performed_size: taffy::Size::ZERO,
        });
        // KaminIDE patch: a keyed leaf keeps a previous leaf of the same key.
        let site = super::work::take_site();
        let key = self.retained.next_key.take();
        if let Some(id) = key.and_then(|key| self.claim_measured(key, &taffy_style, &mut context)) {
            return id;
        }
        if self.frame_tree {
            let keys_on = self.retained.keys_enabled;
            super::work::count(|work| match key {
                Some(_) => work.keyed_unclaimed += 1,
                None if keys_on => work.measured_unkeyed += 1,
                None => work.measured_keys_off += 1,
            });
            if key.is_none() && keys_on {
                super::work::note_unkeyed(site);
            }
        }
        let context = context.expect("measured leaf context");
        let id = if let Some(node) = self.recycle(true) {
            self.taffy
                .reset_node(node, taffy_style, &[], Some(context))
                .expect(EXPECT_MESSAGE);
            LayoutId(node)
        } else {
            self.taffy
                .new_leaf_with_context(taffy_style, context)
                .expect(EXPECT_MESSAGE)
                .into()
        };
        self.created(id, key)
    }

    pub fn request_measured_layout_with_line_baselines(
        &mut self,
        style: Style,
        rem_size: Pixels,
        scale_factor: f32,
        mut measure: impl FnMut(
            Size<Option<Pixels>>,
            Size<AvailableSpace>,
            &mut Window,
            &mut App,
        ) -> (Size<Pixels>, Option<Pixels>, Option<Pixels>, Vec<Pixels>)
        + 'static,
    ) -> LayoutId {
        self.request_measured_layout_with_line_data(
            style,
            rem_size,
            scale_factor,
            move |known, available, window, cx| {
                let (size, first, last, lines) = measure(known, available, window, cx);
                (size, first, last, Some(lines))
            },
        )
    }
}
