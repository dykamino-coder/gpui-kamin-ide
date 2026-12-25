//! A margin length of a band child: pixels, a fraction of the containing
//! block width, or `auto`.

/// A margin length: pixels or a fraction of the containing block width
/// (§8.3: margin percentages refer to the WIDTH in both axes), or `auto`.
#[derive(Clone, Copy, Debug)]
#[test_pub]
pub(crate) enum Edge {
    Px(f32),
    Pct(f32),
    /// An `auto` margin: zero where CSS 2.1 makes it zero (a float,
    /// §10.3.5), the share of the free inline space for a block in flow
    /// (§10.3.3, `flow_kid::inline_start`).
    Auto,
}

impl Edge {
    pub(super) fn at(self, cb: f32) -> f32 {
        match self {
            Edge::Px(v) => v,
            Edge::Pct(k) => k * cb,
            Edge::Auto => 0.0,
        }
    }

    pub(super) fn is_auto(self) -> bool {
        matches!(self, Edge::Auto)
    }
}
