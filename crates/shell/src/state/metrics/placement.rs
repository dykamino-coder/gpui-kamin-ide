//! Ignore the temporary normal-size client area during native restoration.
use super::RootView;
use gpui::{Context, Window, WindowBounds};

fn expanded(window: &Window) -> bool {
    matches!(
        window.window_bounds(),
        WindowBounds::Maximized(_) | WindowBounds::Fullscreen(_)
    )
}

impl RootView {
    pub(crate) fn expect_placement(&mut self, expanded: bool) {
        self.panel_scale.waiting = expanded;
    }

    pub(crate) fn can_remember_window(&self, window: &Window) -> bool {
        window.is_visible() && (!self.panel_scale.waiting || expanded(window))
    }

    pub(super) fn placement_ready(
        &mut self,
        visible: bool,
        expanded: bool,
        dispatched: bool,
    ) -> bool {
        if !visible {
            return false;
        }
        if expanded || dispatched {
            self.panel_scale.waiting = false;
        }
        !self.panel_scale.waiting
    }

    pub(super) fn restored_window(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let visible = window.is_visible();
        if !self.panel_scale.waiting {
            return visible;
        }
        let dispatched = self.panel_scale.dispatched;
        if self.placement_ready(visible, expanded(window), dispatched) {
            return true;
        }
        if visible && !self.panel_scale.posted {
            self.panel_scale.posted = true;
            // GPUI submits the native zoom before building the root. Give
            // the visible window a presentation and a foreground dispatch
            // before accepting a window manager that declined the request.
            // Hidden windows never consume this fallback.
            let root = cx.weak_entity();
            window.on_next_frame(move |window, cx| {
                let handle = window.window_handle();
                cx.spawn(async move |cx| {
                    let _ = handle.update(cx, |_, window, cx| {
                        let _ = root.update(cx, |root, cx| {
                            root.panel_scale.posted = false;
                            root.panel_scale.dispatched = window.is_visible();
                            cx.notify();
                        });
                    });
                })
                .detach();
            });
        }
        false
    }
}
