//! KaminIDE patch: registered opaque calc handles owned by a `TaffyTree`; no
//! supplied pointer is dereferenced.
//!
//! A handle is the 1-based index of a `(px, fraction)` pair times 8 (the low
//! three bits of a `CompactLength` calc pointer are tag bits). Upstream taffy
//! leaves the calc value to the tree (`LayoutPartialTree::resolve_calc_value`),
//! so the registry belongs to the tree: `TaffyTree::clear` drops it with the
//! nodes whose styles carry the handles. The host registers pairs inside
//! `TaffyTree::calc_scope` (while converting styles) and the tree resolves
//! them inside `compute_layout_with_measure`; leaf measure functions, which
//! cannot see the tree, read the same scope through `calc_value`.

#[cfg(feature = "std")]
use std::sync::{Arc, Mutex};

/// KaminIDE patch: an evaluator of a non-linear calculation (a CSS math
/// function with a percentage, `max(24px, 50% - 630px)`): the basis to the
/// value, both in the tree's units.
#[cfg(feature = "std")]
pub type CalcEval = Arc<dyn Fn(f32) -> f32 + Send + Sync>;

/// KaminIDE patch: one registered calculation.
#[cfg(feature = "std")]
#[derive(Clone)]
enum Entry {
    /// `px + fraction × basis`.
    Pair(f32, f32),
    /// Any function of the basis.
    Eval(CalcEval),
}

#[cfg(feature = "std")]
impl core::fmt::Debug for Entry {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Self::Pair(px, fraction) => write!(f, "Pair({px}, {fraction})"),
            Self::Eval(_) => write!(f, "Eval"),
        }
    }
}

/// The calculations of one tree: `(px, fraction)` pairs deduplicated by bit
/// pattern, evaluators by the host's key.
#[cfg(feature = "std")]
#[derive(Debug, Default)]
pub(crate) struct CalcRegistry {
    /// KaminIDE patch: Registered calculations.
    entries: std::vec::Vec<Entry>,
    /// KaminIDE patch: Deduplicated handles indexed by coefficient bit patterns.
    index: std::collections::HashMap<(u32, u32), usize>,
    /// KaminIDE patch: Deduplicated handles of evaluators by the host's key.
    evals: std::collections::HashMap<(u64, u32), usize>,
}

#[cfg(feature = "std")]
impl CalcRegistry {
    /// KaminIDE patch: Intern a coefficient pair and return its opaque handle.
    fn handle(&mut self, px: f32, fraction: f32) -> *const () {
        let entries = &mut self.entries;
        let at = *self
            .index
            .entry((px.to_bits(), fraction.to_bits()))
            .or_insert_with(|| {
                entries.push(Entry::Pair(px, fraction));
                entries.len()
            });
        at.checked_mul(8).expect("calc handle registry overflow") as *const ()
    }

    /// KaminIDE patch: Intern an evaluator under the host's key.
    fn eval_handle(&mut self, key: (u64, u32), eval: CalcEval) -> *const () {
        let entries = &mut self.entries;
        let at = *self.evals.entry(key).or_insert_with(|| {
            entries.push(Entry::Eval(eval));
            entries.len()
        });
        at.checked_mul(8).expect("calc handle registry overflow") as *const ()
    }

    /// KaminIDE patch: The calculation of an opaque calc handle.
    fn entry(&self, handle: *const ()) -> Option<Entry> {
        let address = handle as usize;
        if address == 0 || address & 7 != 0 {
            return None;
        }
        self.entries.get((address >> 3) - 1).cloned()
    }

    /// KaminIDE patch: Remove all registered calculations and handles.
    pub(crate) fn clear(&mut self) {
        self.entries.clear();
        self.index.clear();
        self.evals.clear();
    }
}

/// Shared handle to a tree's registry (the tree stays `Send`).
#[cfg(feature = "std")]
pub(crate) type SharedRegistry = Arc<Mutex<CalcRegistry>>;

#[cfg(feature = "std")]
std::thread_local! {
    static CURRENT: std::cell::RefCell<std::vec::Vec<SharedRegistry>> =
        const { std::cell::RefCell::new(std::vec::Vec::new()) };
}

/// Guard of `TaffyTree::calc_scope`: the tree's registry is current until drop.
#[cfg(feature = "std")]
pub struct CalcScope {
    /// KaminIDE patch: Registry stack depth after entering this scope.
    depth: usize,
    /// KaminIDE patch: Keep registry scopes on the thread that entered them.
    _not_send: core::marker::PhantomData<*const ()>,
}

#[cfg(feature = "std")]
/// KaminIDE patch: Make a registry current until the returned scope is dropped.
pub(crate) fn enter(registry: &SharedRegistry) -> CalcScope {
    let depth = CURRENT.with(|c| {
        let mut c = c.borrow_mut();
        c.push(registry.clone());
        c.len()
    });
    CalcScope {
        depth,
        _not_send: core::marker::PhantomData,
    }
}

#[cfg(feature = "std")]
impl Drop for CalcScope {
    fn drop(&mut self) {
        let _ = CURRENT.try_with(|c| c.borrow_mut().truncate(self.depth - 1));
    }
}

#[cfg(feature = "std")]
/// KaminIDE patch: Access the current registry when a scope is active.
fn with_current<R>(f: impl FnOnce(&mut CalcRegistry) -> R) -> Option<R> {
    let registry = CURRENT.with(|c| c.borrow().last().cloned())?;
    let mut guard = registry.lock().unwrap_or_else(|error| error.into_inner());
    Some(f(&mut guard))
}

/// Register a pixel term and a fraction of the available percentage basis in
/// the current tree's registry (`TaffyTree::calc_scope`). Outside a scope
/// there is no owner: a debug build stops, a release build gets the null
/// handle, which resolves to 0.
#[cfg(feature = "std")]
pub fn calc_handle(px: f32, fraction: f32) -> *const () {
    let handle = with_current(|r| r.handle(px, fraction));
    debug_assert!(
        handle.is_some(),
        "calc handle registered outside TaffyTree::calc_scope"
    );
    handle.unwrap_or(core::ptr::null())
}

/// Register an evaluator of a non-linear calculation under the host's `key`
/// (the expression and the scale it was converted with) in the current
/// tree's registry; an equal key reuses the handle. Outside a scope: as
/// `calc_handle`.
#[cfg(feature = "std")]
pub fn calc_eval_handle(key: (u64, u32), eval: CalcEval) -> *const () {
    let handle = with_current(|r| r.eval_handle(key, eval));
    debug_assert!(
        handle.is_some(),
        "calc handle registered outside TaffyTree::calc_scope"
    );
    handle.unwrap_or(core::ptr::null())
}

#[cfg(feature = "std")]
/// KaminIDE patch: Resolve an opaque calc handle with a basis.
fn resolve(handle: *const (), basis: f32) -> f32 {
    let found = with_current(|r| r.entry(handle)).flatten();
    debug_assert!(
        found.is_some() || handle.is_null(),
        "calc handle unknown to the current tree: {handle:?}"
    );
    match found {
        Some(Entry::Pair(px, fraction)) if fraction == 0.0 => px,
        Some(Entry::Pair(px, fraction)) => px + fraction * basis,
        Some(Entry::Eval(eval)) => eval(basis),
        None => 0.0,
    }
}

#[cfg(not(feature = "std"))]
fn resolve(_handle: *const (), _basis: f32) -> f32 {
    0.0
}

/// Resolve an opaque registered handle without dereferencing it. An unknown
/// handle is a broken link (debug assertion); it resolves to 0 explicitly.
pub fn calc_value(handle: *const (), basis: f32) -> f32 {
    resolve(handle, basis)
}

#[cfg(all(test, feature = "std"))]
mod tests {
    use super::*;

    fn registry() -> SharedRegistry {
        SharedRegistry::default()
    }

    #[test]
    fn equal_bit_patterns_reuse_handles_and_preserve_both_terms() {
        let tree = registry();
        let _scope = enter(&tree);
        let handle = calc_handle(12.5, 0.25);
        assert_eq!(handle, calc_handle(12.5, 0.25));
        assert_ne!(handle as usize, 0);
        assert_eq!(handle as usize & 7, 0);
        assert_eq!(calc_value(handle, 200.0), 62.5);
    }

    #[test]
    fn null_handle_resolves_to_zero() {
        let tree = registry();
        let _scope = enter(&tree);
        assert_eq!(calc_value(core::ptr::null(), 100.0), 0.0);
        assert_eq!(calc_value(core::ptr::null(), f32::NAN), 0.0);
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
    fn clearing_the_tree_frees_its_pairs() {
        let tree = registry();
        let _scope = enter(&tree);
        calc_handle(1.0, 0.5);
        calc_eval_handle((7, 0), Arc::new(|basis| basis));
        tree.lock().unwrap().clear();
        let cleared = tree.lock().unwrap();
        assert!(cleared.entries.is_empty() && cleared.evals.is_empty());
    }

    #[test]
    fn an_evaluator_resolves_with_the_basis_and_is_shared_by_its_key() {
        let tree = registry();
        let _scope = enter(&tree);
        let max = calc_eval_handle((1, 0), Arc::new(|basis| (0.5 * basis - 630.0).max(24.0)));
        assert_eq!(max, calc_eval_handle((1, 0), Arc::new(|_| unreachable!())));
        assert_ne!(max, calc_handle(24.0, 0.0));
        assert_eq!(calc_value(max, 2000.0), 370.0);
        assert_eq!(calc_value(max, 800.0), 24.0);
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
}
