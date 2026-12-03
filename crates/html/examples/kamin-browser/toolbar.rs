//! File opening, folder selection, viewport presets, and window controls.

use crate::{app::Browser, viewport};
use gpui::{Context, IntoElement, Window, div, prelude::*, px, rgb};

pub fn button(
    label: impl Into<gpui::SharedString>,
    id: impl Into<gpui::ElementId>,
) -> gpui::Stateful<gpui::Div> {
    tinted(label, id, (0x364152, 0x4b5b70))
}

/// A toolbar button in `colors` (normal, hovered).
fn tinted(
    label: impl Into<gpui::SharedString>,
    id: impl Into<gpui::ElementId>,
    (normal, hovered): (u32, u32),
) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .flex_shrink_0()
        .px_2()
        .py_1()
        .rounded_sm()
        .bg(rgb(normal))
        .hover(move |style| style.bg(rgb(hovered)))
        .cursor_pointer()
        .child(label.into())
}

impl Browser {
    /// «Record (F9)»; while a session records, a red dot with its time.
    fn record_button(&self, cx: &mut Context<Self>) -> Option<impl IntoElement> {
        #[cfg(not(feature = "why-profiler"))]
        {
            let _ = cx;
            None::<gpui::Div>
        }
        #[cfg(feature = "why-profiler")]
        Some(
            match &self.hud.recorder {
                None => button("Record (F9)", "record"),
                Some(r) => tinted(
                    format!("\u{25CF} REC {}:{:02}", r.seconds() / 60, r.seconds() % 60),
                    "record",
                    (0x8a2b2b, 0xa33b3b),
                ),
            }
            .on_click(cx.listener(|this, _, window, cx| this.toggle_record(window, cx))),
        )
    }

    pub fn toolbar(&self, window: &Window, cx: &mut Context<Self>) -> impl IntoElement {
        let path = self
            .current
            .as_ref()
            .or(self.folder.as_ref())
            .map(|path| path.display().to_string())
            .unwrap_or_else(|| "No page selected".into());
        let open = div()
            .id("open-toolbar")
            .flex()
            .items_center()
            .gap_2()
            .h(px(38.))
            .overflow_x_scroll()
            .child(
                button("Open file", "open-file")
                    .on_click(cx.listener(|this, _, window, cx| this.prompt(false, window, cx))),
            )
            .child(
                button("Open folder", "open-folder")
                    .on_click(cx.listener(|this, _, window, cx| this.prompt(true, window, cx))),
            )
            .child(
                button(
                    if window.is_maximized() || window.is_fullscreen() {
                        "Restore"
                    } else {
                        "Maximize"
                    },
                    "maximize",
                )
                .debug_selector(|| "maximize".into())
                .on_click(cx.listener(|this, _, window, cx| {
                    this.geometry_command(crate::window::Command::MaximizeOrRestore, window, cx);
                })),
            )
            .child(div().flex_shrink_0().child(path));
        let mut controls = div()
            .id("view-toolbar")
            .flex()
            .flex_1()
            .min_w_0()
            .items_center()
            .gap_2()
            .h(px(38.))
            .overflow_x_scroll()
            .child(
                button(format!("Pages ({}) v", self.files.len()), "page-selector")
                    .on_click(cx.listener(|this, _, window, cx| this.toggle_selector(window, cx))),
            )
            .child(
                button(
                    format!(
                        "base.html only: {}",
                        if self.base_only { "ON" } else { "OFF" }
                    ),
                    "base-only",
                )
                .on_click(cx.listener(|this, _, window, cx| this.toggle_base_only(window, cx))),
            )
            .child(
                button("Previous", "previous")
                    .on_click(cx.listener(|this, _, window, cx| this.navigate(-1, window, cx))),
            )
            .child(
                button("Next", "next")
                    .on_click(cx.listener(|this, _, window, cx| this.navigate(1, window, cx))),
            )
            .child(
                button("Reload (F5)", "reload")
                    .on_click(cx.listener(|this, _, window, cx| this.reload(window, cx))),
            )
            .child(
                button("Profiler (F3)", "profiler")
                    .on_click(cx.listener(|this, _, window, cx| this.toggle_hud(window, cx))),
            )
            .children(self.record_button(cx))
            .child(
                button("Open in Chrome", "chrome").on_click(cx.listener(|this, _, _, cx| {
                    if let Some(path) = &this.current {
                        cx.open_with_system(path);
                    }
                })),
            );
        for width in viewport::PRESETS {
            controls = controls.child(
                button(width.to_string(), ("preset", width as usize))
                    .debug_selector(move || format!("preset-{width}"))
                    .on_click(
                        cx.listener(move |this, _, window, cx| this.preset(width, window, cx)),
                    ),
            );
        }
        div()
            .flex()
            .flex_col()
            .flex_shrink_0()
            .h(px(viewport::TOOLBAR_HEIGHT))
            .child(open)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(
                        div()
                            .flex_shrink_0()
                            .child(format!("{:.0} x {:.0}", self.viewport.0, self.viewport.1)),
                    )
                    .child(controls),
            )
    }
}
