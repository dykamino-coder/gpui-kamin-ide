//! Frame body: a row of columns and splitter handles.

use crate::activity::PanelSlot;
use crate::probe::registry::probe_area;
use crate::root::DragKind;
use crate::state::model::RootView;
use crate::ui::activity_bar::activity_bar;
use gpui::prelude::*;
use gpui::{AnyElement, Context, IntoElement, Window, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

impl RootView {
    /// The left side of the window, on the picture: the strip of tools, the
    /// sidebar and its handle.
    pub(crate) fn left_side(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
        p: &'static Palette,
        sidebar_w: f32,
    ) -> AnyElement {
        let glass = self.theme.on_glass();
        // The strip stays when the sidebar is hidden; a click on one of its
        // tools shows the sidebar with that tool, like the strip at the right.
        let strip = activity_bar(
            self.activity.state(PanelSlot::Sidebar),
            // In Customize only the gear is active.
            (!self.cz.customize_open).then_some(self.sidebar_activity),
            self.cz.customize_open,
            self.tool_drag_over_index(PanelSlot::Sidebar),
            self.drop_blocked(PanelSlot::Sidebar),
            self.tool_dragging_in(PanelSlot::Sidebar),
            glass,
            &self.tx,
        );
        let side = div().flex_shrink_0().h_full().flex().child(strip);
        // Customize has its navigation there even while the sidebar is hidden
        // in the workspace.
        if !self.layout.sidebar_visible && !self.cz.customize_open {
            return side.into_any_element();
        }
        let body = if self.cz.customize_open {
            crate::ui::customize::customize_nav(
                self.cz.customize_panel,
                &self.cz.customize_pages,
                self.cz.customize_contrib.as_deref(),
                &self.cz.customize_contrib_collapsed,
                &self.tx,
                glass,
            )
        } else if self.sidebar_activity == "projects" {
            self.sessions_body(window, glass)
        } else {
            let body = self.headed_tool(PanelSlot::Sidebar, p, window, cx);
            let body = body.unwrap_or_else(|| {
                crate::ui::panel_placeholder::activity_placeholder(
                    "circle-large",
                    "No tool selected",
                    p,
                )
            });
            // Files, pages and terminals are read: they stand on a panel.
            div()
                .size_full()
                .p(px(m::SPACE_2))
                .child(crate::ui::card::card(p, body))
                .into_any_element()
        };
        side.child(
            div()
                .relative()
                .h_full()
                .child(probe_area("sidebar"))
                .children(self.card_drop_hint_top(PanelSlot::Sidebar, p))
                .child(crate::ui::sidebar::sidebar(
                    sidebar_w, body, &self.tx, glass,
                )),
        )
        .child(self.splitter(DragKind::Sidebar, cx))
        .into_any_element()
    }

    /// The panels: [chat][file][right] with handles in the gaps, then the strip
    /// of the right tools. Arguments are the built columns.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn body_row(
        &mut self,
        window: &mut Window,
        p: &'static Palette,
        main_wrap: AnyElement,
        main_file_handle: AnyElement,
        file_wrap: AnyElement,
        file_right_handle: AnyElement,
        right_wrap: AnyElement,
        right_fills: bool,
        log_filter_focused: bool,
        design_input_focused: bool,
        no_sessions: bool,
    ) -> AnyElement {
        div()
            .id("body")
            .relative()
            .flex_1()
            .min_h(px(0.))
            .flex()
            .py(px(m::GAP))
            // The other half of each gap is the margin of the panel
            .pl(px(m::GAP / 2.0))
            // `.body { overflow: hidden }`: horizontal
            // column overflow is clipped by the frame (review round 13)
            .overflow_hidden()
            .child(probe_area("body"))
            .map(|body| {
                self.with_customize_area(
                    body,
                    p,
                    log_filter_focused,
                    design_input_focused,
                    [
                        window.viewport_size().width.into(),
                        window.viewport_size().height.into(),
                    ],
                )
            })
            .when(!self.cz.customize_open, {
                // Panels follow the layout toggles (Layout panels popover);
                // welcome lives inside the main card (chat without a session)
                let (mv, fv, rv) = (
                    self.layout.main_visible,
                    crate::layout_visibility::file_column_visible(&self.layout) && !no_sessions,
                    crate::layout_visibility::right_column_visible(&self.layout) && !no_sessions,
                );
                // Without the strip the last panel stands beside the window's edge.
                let rail = if no_sessions {
                    div().w(px(m::GAP / 2.0)).into_any_element()
                } else {
                    self.right_rail(p)
                };
                move |body| {
                    body.when(mv, |b| b.child(main_wrap))
                        .when(fv, |b| b.child(main_file_handle).child(file_wrap))
                        // `{!fill && <div className={resizeHandle}…>}`
                        // (`RightPanel.tsx:113`): in fill mode there is nothing
                        // to drag, so the handle is not rendered (review round 26)
                        .when(rv, |b| {
                            b.when(!right_fills, |b| b.child(file_right_handle))
                                .child(right_wrap)
                        })
                        .child(rail)
                }
            })
            .into_any_element()
    }
}
