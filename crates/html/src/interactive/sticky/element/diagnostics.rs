//! Sticky geometry uses the same diagnostic fields during prepaint and replay.

use super::{Bounds, Edges, Pixels, StickyFrame};
use serde_json::json;

fn rect(bounds: Bounds<Pixels>) -> [f32; 4] {
    [
        bounds.origin.x.into(),
        bounds.origin.y.into(),
        bounds.size.width.into(),
        bounds.size.height.into(),
    ]
}

impl Edges {
    pub(super) fn logged_shift(
        self,
        node: u64,
        phase: &str,
        frame: StickyFrame,
        bounds: Bounds<Pixels>,
    ) -> gpui::Point<Pixels> {
        let shift = self.shift(frame, bounds);
        crate::why::note("sticky.geometry", || {
            let wanted = self.shift(
                StickyFrame {
                    container: None,
                    ..frame
                },
                bounds,
            );
            let zero = shift == gpui::Point::default();
            let reason = if !zero {
                "applied"
            } else if frame.viewport.is_none() {
                "no_scrollport"
            } else if [self.top, self.bottom, self.left, self.right]
                .iter()
                .all(Option::is_none)
            {
                "auto_insets"
            } else if wanted != shift {
                "containing_block_limit"
            } else {
                "within_sticky_view_rectangle"
            };
            json!({
                "node": node, "phase": phase,
                "container": frame.container.map(rect), "scrollport": frame.viewport.map(rect),
                "bounds": rect(bounds), "shift": [f32::from(shift.x), f32::from(shift.y)],
                "wanted_shift": [f32::from(wanted.x), f32::from(wanted.y)], "reason": reason,
            })
            .to_string()
        });
        shift
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, px, size};
    use serde_json::Value;

    #[test]
    fn sticky_geometry_explains_zero_and_replayed_shift() {
        let (_guard, _reader) = crate::why::test_reader();
        let bounds = Bounds::new(point(px(0.), px(-120.)), size(px(100.), px(30.)));
        let short = StickyFrame {
            container: Some(bounds),
            viewport: Some(Bounds::new(point(px(0.), px(0.)), size(px(100.), px(200.)))),
        };
        let edges = Edges {
            top: Some(0.),
            bottom: None,
            left: None,
            right: None,
        };
        assert_eq!(
            edges.logged_shift(7, "prepaint", short, bounds),
            point(px(0.), px(0.))
        );
        let long = StickyFrame {
            container: Some(Bounds::new(bounds.origin, size(px(100.), px(1000.)))),
            ..short
        };
        assert_eq!(
            edges.logged_shift(7, "replay", long, bounds),
            point(px(0.), px(120.))
        );
        let entry = crate::why::to_json(&crate::why::take());
        let rows: Vec<Value> = entry["causes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|cause| {
                assert_eq!(cause["code"], "sticky.geometry");
                assert!(
                    cause["site"]
                        .as_str()
                        .unwrap()
                        .contains("sticky/element/diagnostics.rs:")
                );
                serde_json::from_str(cause["detail"].as_str().unwrap()).unwrap()
            })
            .collect();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["node"], 7);
        assert_eq!(rows[0]["container"], json!([0., -120., 100., 30.]));
        assert_eq!(rows[0]["scrollport"], json!([0., 0., 100., 200.]));
        assert_eq!(rows[0]["bounds"], json!([0., -120., 100., 30.]));
        assert_eq!(rows[0]["shift"], json!([0., 0.]));
        assert_eq!(rows[0]["reason"], "containing_block_limit");
        assert_eq!(rows[1]["phase"], "replay");
        assert_eq!(rows[1]["shift"], json!([0., 120.]));
        assert_eq!(rows[1]["reason"], "applied");
    }
}
