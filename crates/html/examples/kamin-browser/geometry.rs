//! Separate actual window geometry events from service layout recalculation.

use crate::{app::Browser, viewport};
use gpui::{Context, Window, px, size};

impl Browser {
    pub fn resize(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let dims = window.viewport_size();
        let geometry = (
            f32::from(dims.width),
            f32::from(dims.height),
            window.scale_factor(),
        );
        let changed = self.geometry != Some(geometry);
        self.geometry = Some(geometry);
        self.relayout(window, cx);
        // A platform resize may arrive after the dispatch that requested it.
        let requested = changed.then(|| self.resize_request.take()).flatten();
        #[cfg(feature = "why-profiler")]
        if changed {
            if let Some(r) = self.hud.recorder.as_mut() {
                let origin = requested
                    .filter(|((w, h), _)| {
                        let tolerance = 1. / window.scale_factor();
                        (w - geometry.0).abs() <= tolerance && (h - geometry.1).abs() <= tolerance
                    })
                    .map(|(_, origin)| origin)
                    .unwrap_or_else(|| {
                        crate::origin::Origin::current(
                            window,
                            crate::origin::Source::WindowGeometry,
                        )
                    });
                r.action(
                    "resize",
                    std::time::Instant::now(),
                    origin,
                    serde_json::json!({"viewport": [self.viewport.0, self.viewport.1],
                        "scale": window.scale_factor()}),
                );
            }
        }
        #[cfg(not(feature = "why-profiler"))]
        let _ = requested;
    }

    /// Recompute page/chrome layout without inventing a window event.
    pub fn relayout(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let window_size = window.viewport_size();
        let folder = self.folder.is_some();
        #[cfg(feature = "why-profiler")]
        let folder = folder && !self.timing_plain;
        self.viewport = viewport::content(
            (window_size.width.into(), window_size.height.into()),
            folder,
        );
        #[cfg(feature = "why-profiler")]
        if self.timing_plain {
            self.viewport.1 = window_size.height.into();
        }
        if let Some(width) = self.preset_width {
            if viewport::matches_preset(
                window_size.width.into(),
                width,
                folder,
                window.scale_factor(),
            ) {
                self.viewport.0 = width as f32;
            }
        }
        #[cfg(feature = "why-profiler")]
        if let Some(journal) = &self.journal {
            journal.metadata(serde_json::json!({
                "viewport": {"width": self.viewport.0, "height": self.viewport.1},
                "geometry": {
                    "physical_client": {
                        "width": (f32::from(window_size.width) * window.scale_factor()).round(),
                        "height": (f32::from(window_size.height) * window.scale_factor()).round(),
                    },
                    "css_client": {"width": f32::from(window_size.width), "height": f32::from(window_size.height)},
                    "scale": window.scale_factor(),
                },
            }));
        }
        if let Some(page) = &self.page {
            let result = page.update(cx, |page, cx| {
                page.resize(size(px(self.viewport.0), px(self.viewport.1)), cx)
            });
            if let Err(error) = result {
                self.error = Some(format!("Cannot resize page: {error}"));
            }
        }
        cx.notify();
    }
}
