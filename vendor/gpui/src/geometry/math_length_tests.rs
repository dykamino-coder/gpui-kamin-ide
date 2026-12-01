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
        other
            .as_any()
            .downcast_ref::<Max>()
            .is_some_and(|o| o.k.to_bits() == self.k.to_bits())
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
        let (_, leases) = MathLength::collect_leases(|| {
            MathLength::intern(max(width as f32, hash + u64::from(width)))
        });
        drop(leases);
        held.push(MathLength::held());
    }
    let last = *held.last().unwrap();
    // A few entries of tests running beside this one may come and go.
    assert!(last <= held[IDLE_KEEP + 1] + 8, "the table grew: {held:?}");
    assert!(
        last <= IDLE_KEEP + 16,
        "the table holds more than the idle queue: {last}"
    );
}

#[test]
fn a_length_outliving_its_entry_reads_no_other_expression() {
    let (stale, leases) = MathLength::collect_leases(|| MathLength::intern(max(7.0, 0xdead_0001)));
    drop(leases);
    // Release enough other entries that the idle queue frees the slot, and
    // make new ones that may take it.
    let mut taken = Vec::new();
    for i in 0..(2 * IDLE_KEEP as u32) {
        let (length, leases) = MathLength::collect_leases(|| {
            MathLength::intern(max(100.0 + i as f32, 0xdead_1000 + u64::from(i)))
        });
        if length.slot() == stale.slot() {
            taken.push((length, leases));
        }
    }
    assert!(!stale.is_live(), "a freed slot still names the old length");
    for (length, _leases) in &taken {
        assert_ne!(
            *length, stale,
            "a reused slot gives the new length the old bits"
        );
        assert!(length.is_live());
    }
}

#[test]
fn a_panic_while_collecting_leaves_no_scope_open() {
    let depth = || SCOPES.with(|scopes| scopes.borrow().len());
    let before = depth();
    let unwound =
        std::panic::catch_unwind(|| MathLength::collect_leases(|| panic!("in a style build")));
    assert!(unwound.is_err());
    assert_eq!(
        depth(),
        before,
        "the panicking scope stays open and collects later leases"
    );
}

#[test]
fn a_subtraction_after_the_floor_goes_under_it() {
    let (a, _leases) = MathLength::collect_leases(|| MathLength::intern(max(0.5, 0x5eed_0002)));
    // max(max(x, 0) - d, 0) = max(x - d, 0): a gutter out of a floored content box.
    let floored = a.plus(-400.0).floored().plus(-15.0);
    assert_eq!(floored.eval(2000.0), 0.0f32.max(370.0 - 415.0));
    assert_eq!(a.plus(-100.0).floored().plus(-15.0).eval(2000.0), 255.0);
}

#[test]
fn a_released_expression_styled_again_keeps_its_slot() {
    let (first, leases) = MathLength::collect_leases(|| MathLength::intern(max(3.0, 0x99)));
    drop(leases);
    let (again, _leases) = MathLength::collect_leases(|| MathLength::intern(max(3.0, 0x99)));
    assert_eq!(first, again);
}
