//! Frame body: a row of columns and splitter handles.

use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::probe::registry::probe_area;
use crate::root::DragKind;
use crate::state::model::RootView;
use crate::ui::activity_bar::{ActivityEntry, activity_bar};
use crate::ui::sessions_list::sessions_sidebar;
use crate::ui::splitter::v_handle;
use crate::ui::webview_body::gap_wrap;
use gpui::prelude::*;
use gpui::{AnyElement, Context, IntoElement, Window, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

impl RootView {
    /// Window body: [activity][sidebar][chat][file][right] with splitter
    /// handles. Arguments are the already built columns and their wrappers.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn body_row(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
        p: &'static Palette,
        main_wrap: AnyElement,
        main_file_handle: AnyElement,
        file_wrap: AnyElement,
        file_right_handle: AnyElement,
        right_wrap: AnyElement,
        _main_column_present: bool,
        _file_fills: bool,
        right_fills: bool,
        sidebar_w: f32,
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
            // .body padding 0 4: gutters on BOTH sides (review round 1)
            .pl(px(m::BODY_GUTTER_X))
            .pr(px(m::BODY_GUTTER_X))
            // `.body { overflow: hidden }`: horizontal
            // column overflow is clipped by the frame (review round 13)
            .overflow_hidden()
            .child(probe_area("body"))
            // The sidebar's activity strip stays when the sidebar is hidden
            // (titlebar toggle); a click on one of its tools shows the
            // sidebar with that tool, like the right rails.
            .child({
                let tx = self.tx.clone();
                let tx_gear = self.tx.clone();
                activity_bar(
                    &{
                        // Tiles = pinned tools of the Sidebar slot (model)
                        let st = self.activity.state(crate::activity::PanelSlot::Sidebar);
                        st.pinned
                            .iter()
                            .filter_map(|id| {
                                // `lookup` is builtin-only: a pinned
                                // contributed tool fell out of the bar
                                // (review round 13). The original reads the
                                // shared registry (`ActivityBar.tsx:77`).
                                crate::activity::lookup_any(id).map(|(_, icon)| ActivityEntry {
                                    id: crate::activity::static_id(id),
                                    icon: crate::activity::intern(&icon),
                                })
                            })
                            .collect::<Vec<_>>()
                    },
                    &self.tx,
                    // In Customize ONLY the gear is active; tool tiles
                    // are not highlighted (as in the original)
                    if self.cz.customize_open {
                        None
                    } else {
                        Some(self.sidebar_activity)
                    },
                    self.cz.customize_open,
                    self.tool_drag_over_index(crate::activity::PanelSlot::Sidebar),
                    self.drop_blocked(crate::activity::PanelSlot::Sidebar),
                    self.tool_dragging_in(crate::activity::PanelSlot::Sidebar),
                    p,
                    move |id| {
                        let _ = tx.try_send(ShellEvent::ActivityClicked(id));
                    },
                    move || {
                        let _ = tx_gear.try_send(ShellEvent::Cz(CzEvent::ToggleCustomize));
                    },
                    {
                        let tx = self.tx.clone();
                        move |x, y| {
                            let _ = tx.try_send(ShellEvent::OpenToolPicker(
                                crate::activity::PanelSlot::Sidebar,
                                x,
                                y,
                                false,
                            ));
                        }
                    },
                )
            })
            // `AppLayout.tsx:31`: `sidebarShown = sidebarVisible ||
            // inCustomize`: in Customize the sidebar with navigation stays
            // even when it is hidden in the workspace; the flag hides
            // only the sidebar body; the tool strip above stays (layout_flags).
            .when(
                self.layout.sidebar_visible || self.cz.customize_open,
                |body| {
                    body.child(
                        div()
                            .relative()
                            // `gap_wrap` gives px(4) on both sides, while the
                            // original takes the gap from `.body { gap }`;
                            // otherwise the sidebar body is 8px narrower (measured round 8)
                            .w(px(sidebar_w + 8.0))
                            // `.sidebar { flex-shrink: 1; min-width: 100 }`
                            // (`Sidebar.module.css:10`, `Sidebar.tsx:55`):
                            // when width is short the sidebar shrinks instead of
                            // pushing its neighbours out (review round 13)
                            .flex_shrink_1()
                            .min_w(px(m::PANEL_MIN_SIZE))
                            .h_full()
                            .child(probe_area("sidebar"))
                            .children(
                                self.card_drop_hint_top(crate::activity::PanelSlot::Sidebar, p),
                            )
                            .child(gap_wrap(if self.cz.customize_open {
                                // Customize: a FLAT sidebar without card/
                                // border (as in the original; glint card removed)
                                crate::ui::customize::customize_nav(
                                    self.cz.customize_panel,
                                    &self.cz.customize_pages,
                                    self.cz.customize_contrib.as_deref(),
                                    &self.cz.customize_contrib_collapsed,
                                    &self.tx,
                                    p,
                                )
                            } else if self.sidebar_activity == "projects" {
                                sessions_sidebar(
                                    self.sessions.as_ref(),
                                    &self.expanded_projects,
                                    self.renaming_session
                                        .as_deref()
                                        .zip(self.rename_input.as_ref()),
                                    self.hover_pill.as_deref(),
                                    crate::ui::sessions_list::ListView {
                                        scroll: &self.sessions_scroll,
                                        height: window.viewport_size().height.into(),
                                    },
                                    &self.tx,
                                    p,
                                )
                            } else {
                                // Original `Sidebar.tsx:81-85`: the sidebar
                                // body is the active tool's `ActivityBody`
                                // (tree, extensions, problems, terminal,
                                // contributed), otherwise "No tool selected"
                                self.tool_body(crate::activity::PanelSlot::Sidebar, p, window, cx)
                                    .unwrap_or_else(|| {
                                        crate::ui::panel_placeholder::activity_placeholder(
                                            "circle-large",
                                            "No tool selected",
                                            p,
                                        )
                                    })
                            })),
                    )
                    .child(v_handle(
                        "sidebar-handle",
                        p,
                        self.handle_show("sidebar-handle", DragKind::Sidebar),
                        self.drag.is_some(),
                        cx.listener(move |this, e: &gpui::MouseDownEvent, window, cx| {
                            let vw = f32::from(window.viewport_size().width);
                            this.begin_drag(DragKind::Sidebar, f32::from(e.position.x), vw);
                            cx.notify();
                        }),
                        cx.listener(move |this, hovered: &bool, _, cx| {
                            if this.hover_handle("sidebar-handle", *hovered) {
                                cx.notify();
                            }
                        }),
                    ))
                },
            )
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
                    self.layout.file_panel_visible && !no_sessions,
                    crate::layout_visibility::right_column_visible(&self.layout) && !no_sessions,
                );
                // A hidden right panel keeps its rails at the outer edge.
                let hidden_right_rails =
                    (crate::layout_visibility::right_rails(&self.layout, no_sessions)
                        == crate::layout_visibility::RightRails::StackAlone)
                        .then(|| self.right_rail_stack(p));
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
                        .children(hidden_right_rails)
                }
            })
            .into_any_element()
    }
}
