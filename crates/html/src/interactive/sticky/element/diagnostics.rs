//! Sticky geometry by node in the DevTools `why` geometry rows, during
//! prepaint and replay alike: the containing block, scrollport, bounds and
//! shift, and why the shift is what it is. Recorded only on request
//! (`kamin_style::journal::request_geometry`).

use super::{Bounds, Edges, Pixels, StickyFrame};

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
        phase: &'static str,
        frame: StickyFrame,
        bounds: Bounds<Pixels>,
    ) -> gpui::Point<Pixels> {
        let shift = self.shift(frame, bounds);
        kamin_style::journal::geometry(|| {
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
            kamin_style::journal::Row {
                node,
                kind: "sticky",
                phase,
                bounds: rect(bounds),
                container: frame.container.map(rect),
                scrollport: frame.viewport.map(rect),
                shift: Some([f32::from(shift.x), f32::from(shift.y)]),
                wanted_shift: Some([f32::from(wanted.x), f32::from(wanted.y)]),
                reason,
                ..Default::default()
            }
        });
        shift
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, px, size};

    #[test]
    fn sticky_geometry_explains_zero_and_replayed_shift() {
        let (_guard, _reader) = crate::why::test_reader();
        let _geometry = kamin_style::journal::request_geometry();
        kamin_style::journal::take_geometry();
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
        // A draw keeps one row per node: the replay is the next draw's.
        kamin_style::journal::window_frame(true, None);
        let long = StickyFrame {
            container: Some(Bounds::new(bounds.origin, size(px(100.), px(1000.)))),
            ..short
        };
        assert_eq!(
            edges.logged_shift(7, "replay", long, bounds),
            point(px(0.), px(120.))
        );
        let (rows, more) = kamin_style::journal::take_geometry();
        let rows: Vec<_> = rows.into_iter().filter(|r| r.node == 7).collect();
        assert_eq!((rows.len(), more), (2, 0));
        assert_eq!(rows[0].kind, "sticky");
        assert_eq!(rows[0].container, Some([0., -120., 100., 30.]));
        assert_eq!(rows[0].scrollport, Some([0., 0., 100., 200.]));
        assert_eq!(rows[0].bounds, [0., -120., 100., 30.]);
        assert_eq!(rows[0].shift, Some([0., 0.]));
        assert_eq!(rows[0].reason, "containing_block_limit");
        assert_eq!((rows[1].phase, rows[1].draw), ("replay", rows[0].draw + 1));
        assert_eq!(rows[1].shift, Some([0., 120.]));
        assert_eq!(rows[1].reason, "applied");
    }
}
