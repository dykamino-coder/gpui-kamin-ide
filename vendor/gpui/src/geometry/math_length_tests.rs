//! Tests of the math length table: sharing, corrections, lifetime.

use super::*;

/// `max(k × basis - 630, 24)`; `hash` is what it reports.
struct Max {
    k: f32,
    hash: u64,
}

impl CalcExpr for Max {
    fn eval(&self, basis: f32) -> f32 {
        (self.k * basis - 630.0).max(24.0)
    }
    fn hash64(&self) -> u64 {
        self.hash
    }
    fn same(&self, other: &dyn CalcExpr) -> bool {
        other.as_any().downcast_ref::<Max>().is_some_and(|o| o.k.to_bits() == self.k.to_bits())
    }
    fn as_any(&self) -> &dyn std::any::Any {
        self
    }
}

fn max(k: f32, hash: u64) -> Arc<dyn CalcExpr> {
    Arc::new(Max { k, hash })
}

#[test]
fn equal_expressions_share_an_entry_and_corrections_make_none() {
    let ((a, b, c), _leases) = MathLength::collect_leases(|| {
        (
            MathLength::intern(max(0.5, 0x5eed_0001)),
            MathLength::intern(max(0.5, 0x5eed_0001)),
            // Same hash, other expression: its own entry, compared exactly.
            MathLength::intern(max(0.25, 0x5eed_0001)),
        )
    });
    assert_eq!(a, b);
    assert_ne!(a.slot(), c.slot());
    assert_eq!(a.eval(2000.0), 370.0);
    assert_eq!(c.eval(4000.0), 370.0);
    assert_eq!(a.eval(800.0), 24.0);
    assert_eq!((-a).eval(2000.0), -370.0);
    assert_eq!(a.plus(15.0).eval(2000.0), 385.0);
    assert_eq!((-a).plus(100.0).floored().eval(2000.0), 0.0);
    assert_eq!(a.plus(15.0).slot(), a.slot());
    assert_eq!(a.plus(0.0), a);
}

#[test]
fn restyling_at_new_widths_keeps_the_table_flat() {
    // Each "frame" styles one expression that differs per width (a viewport
    // unit folded into it) and drops the previous style: the table holds the
    // live entries plus a bounded idle queue, whatever the number of widths.
    let hash = 0x77_0000;
    let mut held = Vec::new();
    for width in 0..(4 * IDLE_KEEP as u32) {
        let (_, leases) = MathLength::collect_leases(|| MathLength::intern(max(width as f32, hash + u64::from(width))));
        drop(leases);
        held.push(MathLength::held());
    }
    let last = *held.last().unwrap();
    // A few entries of tests running beside this one may come and go.
    assert!(last <= held[IDLE_KEEP + 1] + 8, "the table grew: {held:?}");
    assert!(last <= IDLE_KEEP + 16, "the table holds more than the idle queue: {last}");
}

#[test]
fn a_released_expression_styled_again_keeps_its_slot() {
    let (first, leases) = MathLength::collect_leases(|| MathLength::intern(max(3.0, 0x99)));
    drop(leases);
    let (again, _leases) = MathLength::collect_leases(|| MathLength::intern(max(3.0, 0x99)));
    assert_eq!(first, again);
}
