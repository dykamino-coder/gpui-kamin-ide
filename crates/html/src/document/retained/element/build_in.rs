//! Draw-time layout for a host that did not prepare this placement.

use super::Retained;
use crate::document::retained::UpdatePhase;
use gpui::{App, Bounds, LayoutId, Pixels, RetainedPrepaint, Style, Window, px, size};

impl Retained {
    pub(super) fn request_viewport_layout(
        &mut self,
        window: &mut Window,
        cx: &mut App,
    ) -> LayoutId {
        let resources = self.slot.resources_unchanged(&self.builder.state, window);
        self.builder.layout_keys = self.key.is_some() && resources;
        self.unbuilt |= !resources && self.tree.is_none();
        if std::mem::take(&mut self.unbuilt) {
            self.preparation = None;
            self.slot.preparation.take();
            self.slot.builds.set(self.slot.builds.get() + 1);
            kamin_style::journal::window_document_build();
            self.slot.inside_draw.set(self.slot.inside_draw.get() + 1);
            let (tree, flow) = self.builder.build(true, false, window.hover_view(cx));
            self.tree = Some(tree);
            self.flow = flow;
        }
        self.check_place(window, cx);
        let before = window.next_frame_callback_count();
        let id = if self.laid_out.is_none()
            && let Some(tree) = self.tree.as_mut()
        {
            let keys = self.builder.layout_keys;
            let (id, inputs) = window.record_layout_inputs(|window| {
                window.with_layout_keys(keys, |window| tree.request_layout(window, cx))
            });
            self.layout_inputs = inputs;
            id
        } else {
            let (w, h) = self.builder.opts.viewport;
            let style = Style {
                size: size(px(w).into(), px(h).into()),
                ..Style::default()
            };
            window.request_layout(style, None, cx)
        };
        self.scheduled += window.next_frame_callback_count().saturating_sub(before);
        id
    }

    /// Дерево шага, собранное для другого места в кадре, не годится: ключи
    /// состояний его элементов отличались бы от кадра — тогда кадр
    /// собирается здесь, как без шага.
    fn check_place(&mut self, window: &Window, cx: &App) {
        if self
            .laid_out
            .as_ref()
            .is_some_and(|parent| !window.element_stands_under(parent))
        {
            self.laid_out = None;
            self.checked = None;
            self.scheduled = 0;
            self.slot.builds.set(self.slot.builds.get() + 1);
            kamin_style::journal::window_document_build();
            self.slot.inside_draw.set(self.slot.inside_draw.get() + 1);
            // The old tree goes first: what it took from the records returns there.
            self.tree = None;
            self.preparation = None;
            self.slot.preparation.take();
            let (tree, flow) = self.builder.build(true, false, window.hover_view(cx));
            self.tree = Some(tree);
            self.flow = flow;
        }
    }

    /// Дерево не подошло к записи: собрать и разложить в тех же границах.
    pub(super) fn build_in(
        &mut self,
        bounds: Bounds<Pixels>,
        layout: std::rc::Rc<gpui::RetainedLayoutTree>,
        window: &mut Window,
        cx: &mut App,
    ) -> RetainedPrepaint {
        self.tree = None;
        let (mut tree, flow, inputs, preparation) =
            self.builder
                .layout_checked(bounds, layout, window, cx, |phase| {
                    if phase == UpdatePhase::Built {
                        self.slot.builds.set(self.slot.builds.get() + 1);
                        kamin_style::journal::window_document_build();
                        self.slot.inside_draw.set(self.slot.inside_draw.get() + 1);
                    }
                });
        self.layout_inputs = inputs;
        let (_, prepaint) = window.record_retained_prepaint(|w| {
            preparation.enter(w, |w| tree.prepaint_at(bounds.origin, w, cx));
        });
        self.slot.preparation.replace(Some(preparation.clone()));
        self.preparation = Some(preparation);
        self.tree = Some(tree);
        self.flow = flow;
        prepaint
    }
}
