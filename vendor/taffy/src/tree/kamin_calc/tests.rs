//! Tests of the tree's calc registry: pairs, expression uses, scopes.

use super::*;

fn registry() -> SharedRegistry {
    SharedRegistry::default()
}

/// `max(k × basis - 630, 24)`; `hash` is what it reports, so two
/// expressions can be made to collide.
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
    fn as_any(&self) -> &dyn core::any::Any {
        self
    }
}

fn term(k: f32, hash: u64) -> CalcTerm {
    CalcTerm {
        expr: Arc::new(Max { k, hash }),
        scale: 1.0,
        negate: false,
        add: 0.0,
        floor: false,
    }
}

#[test]
fn equal_bit_patterns_reuse_handles_and_preserve_both_terms() {
    let tree = registry();
    let _scope = enter(&tree);
    let handle = calc_handle(12.5, 0.25);
    assert_eq!(handle, calc_handle(12.5, 0.25));
    assert_ne!(handle.to_bits(), 0);
    assert_eq!(handle.to_bits() & 7, 0);
    assert_eq!(calc_value(handle, 200.0), 62.5);
}

#[test]
fn null_handle_resolves_to_zero() {
    let tree = registry();
    let _scope = enter(&tree);
    assert_eq!(calc_value(CalcHandle::from_bits(0), 100.0), 0.0);
    assert_eq!(calc_value(CalcHandle::from_bits(0), f32::NAN), 0.0);
}

#[test]
#[cfg_attr(
    debug_assertions,
    should_panic(expected = "unknown to the current tree")
)]
fn handles_of_another_tree_are_not_resolved() {
    let (a, b) = (registry(), registry());
    let handle = {
        let _scope = enter(&a);
        calc_handle(12.5, 0.25)
    };
    let _scope = enter(&b);
    assert_eq!(calc_value(handle, 100.0), 0.0);
}

#[test]
fn pixel_only_calculation_does_not_depend_on_an_unknown_basis() {
    let tree = registry();
    let _scope = enter(&tree);
    let handle = calc_handle(12.5, 0.0);
    assert_eq!(calc_value(handle, f32::NAN), 12.5);
    assert_eq!(calc_value(handle, f32::INFINITY), 12.5);
}

#[test]
fn clearing_the_tree_frees_its_pairs_and_terms() {
    let tree = registry();
    let _scope = enter(&tree);
    calc_handle(1.0, 0.5);
    calc_term_handle(term(0.5, 7));
    tree.lock().unwrap().clear();
    let cleared = tree.lock().unwrap();
    assert!(cleared.entries.is_empty() && cleared.terms.is_empty());
}

#[test]
fn an_expression_resolves_with_the_basis_and_equal_uses_share_a_handle() {
    let tree = registry();
    let _scope = enter(&tree);
    let max = calc_term_handle(term(0.5, 1));
    assert_eq!(max, calc_term_handle(term(0.5, 1)));
    assert_ne!(max, calc_handle(24.0, 0.0));
    assert_eq!(calc_value(max, 2000.0), 370.0);
    assert_eq!(calc_value(max, 800.0), 24.0);
}

#[test]
fn colliding_hashes_of_different_expressions_keep_their_own_handles() {
    let tree = registry();
    let _scope = enter(&tree);
    let a = calc_term_handle(term(0.5, 42));
    let b = calc_term_handle(term(0.25, 42));
    assert_ne!(a, b);
    assert_eq!(calc_value(a, 2000.0), 370.0);
    assert_eq!(calc_value(b, 4000.0), 370.0);
    assert_eq!(tree.lock().unwrap().entries.len(), 2);
}

#[test]
fn the_corrections_of_a_use_apply_in_host_units() {
    let tree = registry();
    let _scope = enter(&tree);
    // Logical 2000 at scale 2 is 4000 device pixels: max(370, 24) logical.
    let scaled = CalcTerm {
        scale: 2.0,
        ..term(0.5, 1)
    };
    assert_eq!(calc_value(calc_term_handle(scaled.clone()), 4000.0), 740.0);
    let moved = CalcTerm {
        add: 15.0,
        ..scaled.clone()
    };
    assert_eq!(calc_value(calc_term_handle(moved), 4000.0), 770.0);
    let negated = CalcTerm {
        negate: true,
        add: 100.0,
        floor: true,
        ..scaled
    };
    assert_eq!(calc_value(calc_term_handle(negated), 4000.0), 0.0);
}

#[test]
#[cfg(feature = "calc")]
fn compact_length_tagging_roundtrips_the_opaque_handle() {
    let tree = registry();
    let _scope = enter(&tree);
    let value = crate::style::Dimension::calc(calc_handle(12.5, 0.25));
    assert_eq!(
        crate::util::MaybeResolve::maybe_resolve(value, Some(100.0), calc_value),
        Some(37.5)
    );
}
