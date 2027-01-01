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

use crate::CalcHandle;
#[cfg(feature = "std")]
use std::sync::{Arc, Mutex};

/// KaminIDE patch: a non-linear calculation of the host (a CSS math function
/// with a percentage, `max(24px, 50% - 630px)`) as a function of the
/// percentage basis. Equal expressions are one registry entry: they are
/// found by `hash64` and told apart by `same`, an exact comparison, so two
/// expressions with one hash never share a handle.
#[cfg(feature = "std")]
pub trait CalcExpr: Send + Sync {
    /// The value at `basis`, both in the host's units.
    fn eval(&self, basis: f32) -> f32;
    /// A hash of the expression: equal expressions hash alike.
    fn hash64(&self) -> u64;
    /// Whether `other` is the same expression.
    fn same(&self, other: &dyn CalcExpr) -> bool;
    /// The expression as `Any`, for `same` to downcast `other`.
    fn as_any(&self) -> &dyn core::any::Any;
}

/// KaminIDE patch: a registered use of an expression in the tree's units:
/// `scale × max?(±expr(basis / scale) + add, 0)` — the host's units are
/// logical pixels, the tree's device pixels; the sign, the added length and
/// the floor at zero are corrections of the use (a gutter, a box offset), not
/// new expressions.
#[cfg(feature = "std")]
#[derive(Clone)]
pub struct CalcTerm {
    /// The expression.
    pub expr: Arc<dyn CalcExpr>,
    /// Tree units per host unit.
    pub scale: f32,
    /// The expression's value is negated before `add`.
    pub negate: bool,
    /// Added to the (negated) value, in host units.
    pub add: f32,
    /// The result is at least 0.
    pub floor: bool,
}

#[cfg(feature = "std")]
impl CalcTerm {
    /// KaminIDE patch: The value at `basis` in the tree's units.
    fn value(&self, basis: f32) -> f32 {
        let v = self.expr.eval(basis / self.scale);
        let v = if self.negate { -v } else { v } + self.add;
        let v = if self.floor { v.max(0.0) } else { v };
        v * self.scale
    }

    /// KaminIDE patch: The hash of the use: of its expression and corrections.
    fn hash64(&self) -> u64 {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        let tail = (
            self.scale.to_bits(),
            self.negate,
            self.add.to_bits(),
            self.floor,
        );
        (self.expr.hash64(), tail).hash(&mut h);
        h.finish()
    }

    /// KaminIDE patch: Whether both are the same use of the same expression.
    fn same(&self, other: &Self) -> bool {
        self.scale.to_bits() == other.scale.to_bits()
            && self.negate == other.negate
            && self.add.to_bits() == other.add.to_bits()
            && self.floor == other.floor
            && self.expr.same(&*other.expr)
    }
}

/// KaminIDE patch: one registered calculation.
#[cfg(feature = "std")]
#[derive(Clone)]
enum Entry {
    /// `px + fraction × basis`.
    Pair(f32, f32),
    /// A use of a non-linear expression.
    Term(CalcTerm),
}

#[cfg(feature = "std")]
impl core::fmt::Debug for Entry {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Self::Pair(px, fraction) => write!(f, "Pair({px}, {fraction})"),
            Self::Term(_) => write!(f, "Term"),
        }
    }
}

#[cfg(feature = "std")]
impl Entry {
    /// KaminIDE patch: The value at `basis`. A pair without a fraction does
    /// not read the basis, which may be unknown (NaN or infinite).
    fn value(&self, basis: f32) -> f32 {
        match self {
            Self::Pair(px, 0.0) => *px,
            Self::Pair(px, fraction) => px + fraction * basis,
            Self::Term(term) => term.value(basis),
        }
    }
}

/// The calculations of one tree: `(px, fraction)` pairs deduplicated by bit
/// pattern, expression uses by `CalcTerm::same`.
#[cfg(feature = "std")]
#[derive(Debug, Default)]
pub(crate) struct CalcRegistry {
    /// KaminIDE patch: Registered calculations.
    entries: std::vec::Vec<Entry>,
    /// KaminIDE patch: Deduplicated handles indexed by coefficient bit patterns.
    index: std::collections::HashMap<(u32, u32), usize>,
    /// KaminIDE patch: Handles of expression uses by their hash (each
    /// candidate compared exactly).
    terms: std::collections::HashMap<u64, std::vec::Vec<usize>>,
}

#[cfg(feature = "std")]
impl CalcRegistry {
    /// KaminIDE patch: Intern a coefficient pair and return its opaque handle.
    fn handle(&mut self, px: f32, fraction: f32) -> CalcHandle {
        let entries = &mut self.entries;
        let at = *self
            .index
            .entry((px.to_bits(), fraction.to_bits()))
            .or_insert_with(|| {
                entries.push(Entry::Pair(px, fraction));
                entries.len()
            });
        CalcHandle::from_bits(at.checked_mul(8).expect("calc handle registry overflow") as u64)
    }

    /// KaminIDE patch: Intern an expression use; an equal use takes its handle.
    fn term_handle(&mut self, term: CalcTerm) -> CalcHandle {
        let candidates = self.terms.entry(term.hash64()).or_default();
        let found = candidates
            .iter()
            .copied()
            .find(|&at| matches!(self.entries.get(at - 1), Some(Entry::Term(t)) if t.same(&term)));
        let at = found.unwrap_or_else(|| {
            self.entries.push(Entry::Term(term));
            candidates.push(self.entries.len());
            self.entries.len()
        });
        CalcHandle::from_bits(at.checked_mul(8).expect("calc handle registry overflow") as u64)
    }

    /// KaminIDE patch: The calculation of an opaque calc handle.
    fn entry(&self, handle: CalcHandle) -> Option<&Entry> {
        let address = handle.to_bits() as usize;
        if address == 0 || address & 7 != 0 {
            return None;
        }
        self.entries.get((address >> 3) - 1)
    }

    /// KaminIDE patch: How many calculations are registered.
    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }

    /// KaminIDE patch: Remove all registered calculations and handles.
    pub(crate) fn clear(&mut self) {
        self.entries.clear();
        self.index.clear();
        self.terms.clear();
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
pub fn calc_handle(px: f32, fraction: f32) -> CalcHandle {
    let handle = with_current(|r| r.handle(px, fraction));
    debug_assert!(
        handle.is_some(),
        "calc handle registered outside TaffyTree::calc_scope"
    );
    handle.unwrap_or(CalcHandle::from_bits(0))
}

/// Register a use of a non-linear expression in the current tree's
/// registry; an equal use (`CalcTerm::same`) reuses the handle. Outside a
/// scope: as `calc_handle`.
#[cfg(feature = "std")]
pub fn calc_term_handle(term: CalcTerm) -> CalcHandle {
    let handle = with_current(|r| r.term_handle(term));
    debug_assert!(
        handle.is_some(),
        "calc handle registered outside TaffyTree::calc_scope"
    );
    handle.unwrap_or(CalcHandle::from_bits(0))
}

#[cfg(feature = "std")]
/// KaminIDE patch: Resolve an opaque calc handle with a basis, under the
/// registry's lock (no copy of the entry).
fn resolve(handle: CalcHandle, basis: f32) -> f32 {
    let found = with_current(|r| r.entry(handle).map(|e| e.value(basis))).flatten();
    debug_assert!(
        found.is_some() || handle.to_bits() == 0,
        "calc handle unknown to the current tree: {handle:?}"
    );
    found.unwrap_or(0.0)
}

#[cfg(not(feature = "std"))]
fn resolve(_handle: CalcHandle, _basis: f32) -> f32 {
    0.0
}

/// Resolve an opaque registered handle without dereferencing it. An unknown
/// handle is a broken link (debug assertion); it resolves to 0 explicitly.
pub fn calc_value(handle: CalcHandle, basis: f32) -> f32 {
    resolve(handle, basis)
}

#[cfg(all(test, feature = "std"))]
mod tests;
