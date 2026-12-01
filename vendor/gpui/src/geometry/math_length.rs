//! KaminIDE patch: a CSS math function over a percentage basis as a layout
//! length (`DefiniteLength::Math`).
//!
//! `min()`, `max()`, `clamp()` and the other math functions of css-values-4
//! §10 keep a percentage until used-value time, and with a comparison in
//! them the value is not a linear `calc(<px> + <fraction>)`
//! (`DefiniteLength::Calc`): `max(24px, 50% - 630px)` needs the basis first.
//! The host supplies the expression (`taffy::tree::CalcExpr`, logical pixels
//! in and out); layout registers it with the tree (`CalcTerm`).
//!
//! `DefiniteLength` is `Copy`, so the expression lives in a table and the
//! length holds its slot plus the corrections of this use (sign, an added
//! length, a floor at zero): a gutter or a box offset is not a new entry.
//! An entry lives while a `MathLease` of it lives: the host keeps the leases
//! of the lengths it put into a style with that style (`Style::math_leases`),
//! as Blink keeps a `CalculationValue` alive by the `ComputedStyle` holding it.
//! A released entry waits in a bounded idle queue, so the same expression
//! styled again next frame keeps its slot, then the slot is reused: the table
//! holds the live expressions plus at most `IDLE_KEEP`. Equal expressions
//! share an entry, found by hash and compared exactly (`CalcExpr::same`).

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, OnceLock, Weak};
pub use taffy::tree::CalcExpr;

/// Released entries kept for a restyle that brings the same expression back.
const IDLE_KEEP: usize = 256;
const NEGATE: u32 = 1 << 31;
const FLOOR: u32 = 1 << 30;
/// The slot's generation, bumped each time a freed slot takes another
/// expression: a length outliving its lease names a generation the slot no
/// longer has, and reads nothing instead of another expression.
const GEN_SHIFT: u32 = 22;
const GEN: u32 = (FLOOR - 1) & !SLOT;
const SLOT: u32 = (1 << GEN_SHIFT) - 1;

/// A math function length: a table slot and the corrections of this use,
/// `max?(±expr(basis) + add, 0)` in logical pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MathLength {
    bits: u32,
    add: f32,
}

/// Keeps an entry of the table alive (`MathLength::intern`).
#[derive(Clone)]
pub struct MathLease(#[allow(dead_code)] Arc<LeaseInner>);

struct LeaseInner {
    slot: u32,
}

struct Slot {
    expr: Arc<dyn CalcExpr>,
    hash: u64,
    lease: Weak<LeaseInner>,
}

#[derive(Default)]
struct Table {
    slots: Vec<Option<Slot>>,
    /// The generation of each slot (`GEN`), in the bits it takes in a length.
    gens: Vec<u32>,
    free: Vec<u32>,
    index: HashMap<u64, Vec<u32>>,
    /// Released slots, oldest first (a slot may appear again after a reuse;
    /// only a slot still released is freed).
    idle: VecDeque<u32>,
}

fn lock() -> std::sync::MutexGuard<'static, Table> {
    static TABLE: OnceLock<Mutex<Table>> = OnceLock::new();
    TABLE
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

std::thread_local! {
    static SCOPES: std::cell::RefCell<Vec<Vec<MathLease>>> = const { std::cell::RefCell::new(Vec::new()) };
}

impl Table {
    /// The bits of a length of `expr` (slot and generation) and its lease.
    fn lease(&mut self, expr: Arc<dyn CalcExpr>) -> (u32, MathLease) {
        let hash = expr.hash64();
        let found = self.index.get(&hash).and_then(|slots| {
            slots.iter().copied().find(|&s| {
                self.slots[s as usize]
                    .as_ref()
                    .is_some_and(|slot| slot.expr.same(&*expr))
            })
        });
        if let Some(at) = found {
            let bits = at | self.gens[at as usize];
            let slot = self.slots[at as usize].as_mut().expect("indexed slot");
            if let Some(live) = slot.lease.upgrade() {
                return (bits, MathLease(live));
            }
            let live = Arc::new(LeaseInner { slot: at });
            slot.lease = Arc::downgrade(&live);
            return (bits, MathLease(live));
        }
        let at = match self.free.pop() {
            Some(at) => {
                let generation = &mut self.gens[at as usize];
                *generation = (*generation + (1 << GEN_SHIFT)) & GEN;
                at
            }
            None => {
                self.slots.push(None);
                self.gens.push(0);
                u32::try_from(self.slots.len() - 1)
                    .ok()
                    .filter(|s| *s <= SLOT)
                    .expect("math length table overflow")
            }
        };
        let live = Arc::new(LeaseInner { slot: at });
        self.slots[at as usize] = Some(Slot {
            expr,
            hash,
            lease: Arc::downgrade(&live),
        });
        self.index.entry(hash).or_default().push(at);
        (at | self.gens[at as usize], MathLease(live))
    }

    fn release(&mut self, at: u32) {
        self.idle.push_back(at);
        while self.idle.len() > IDLE_KEEP {
            let Some(old) = self.idle.pop_front() else {
                break;
            };
            let released = self.slots[old as usize]
                .as_ref()
                .is_some_and(|s| s.lease.strong_count() == 0);
            if !released || self.idle.contains(&old) {
                continue;
            }
            let slot = self.slots[old as usize].take().expect("released slot");
            if let Some(slots) = self.index.get_mut(&slot.hash) {
                slots.retain(|s| *s != old);
                if slots.is_empty() {
                    self.index.remove(&slot.hash);
                }
            }
            self.free.push(old);
        }
    }

    /// The expression of a length's `bits`; none when its slot was freed or
    /// holds another generation (a length that outlived its lease).
    fn expr(&self, bits: u32) -> Option<Arc<dyn CalcExpr>> {
        let at = (bits & SLOT) as usize;
        let expr = self
            .slots
            .get(at)
            .and_then(|s| s.as_ref())
            .filter(|_| self.gens[at] == bits & GEN)
            .map(|s| s.expr.clone());
        debug_assert!(expr.is_some(), "math length of a freed or reused slot {at}");
        expr
    }

    /// Entries that hold an expression (live or idle).
    fn held(&self) -> usize {
        self.slots.iter().filter(|s| s.is_some()).count()
    }
}

impl Drop for LeaseInner {
    fn drop(&mut self) {
        lock().release(self.slot);
    }
}

impl MathLength {
    /// The length of `expr`; an equal expression shares its entry. The
    /// lease goes to the innermost `collect_leases` of the thread: a length
    /// interned outside one has no owner (a debug build stops; in a release
    /// build its entry is only idle).
    pub fn intern(expr: Arc<dyn CalcExpr>) -> Self {
        let (bits, lease) = lock().lease(expr);
        let kept = SCOPES.with(|scopes| {
            scopes
                .borrow_mut()
                .last_mut()
                .map(|scope| scope.push(lease))
        });
        debug_assert!(
            kept.is_some(),
            "MathLength::intern outside MathLength::collect_leases"
        );
        Self { bits, add: 0.0 }
    }

    /// Run `f` and return the leases of the lengths it interned: their
    /// owner keeps them while it uses the lengths. The scope closes when `f`
    /// unwinds too, so a panic leaves no scope collecting later leases.
    pub fn collect_leases<R>(f: impl FnOnce() -> R) -> (R, MathLeases) {
        struct Scope(usize);
        impl Drop for Scope {
            fn drop(&mut self) {
                let _ = SCOPES.try_with(|scopes| scopes.borrow_mut().truncate(self.0));
            }
        }
        let scope = Scope(SCOPES.with(|scopes| {
            let mut scopes = scopes.borrow_mut();
            scopes.push(Vec::new());
            scopes.len() - 1
        }));
        let result = f();
        let leases = SCOPES
            .with(|scopes| scopes.borrow_mut().pop())
            .unwrap_or_default();
        drop(scope);
        (result, MathLeases::new(leases))
    }

    /// This length plus `delta` logical pixels (a scrollbar gutter, a holder
    /// offset): the same entry with another correction. After the floor only
    /// a subtraction is taken (a gutter out of a content box), and it goes
    /// under the floor: a box size is never negative, so `max(x, 0) - d`
    /// with a used size floored at zero is `max(x - d, 0)`.
    pub fn plus(self, delta: f32) -> Self {
        debug_assert!(
            self.bits & FLOOR == 0 || delta <= 0.0,
            "an addition after the floor"
        );
        Self {
            add: self.add + delta,
            ..self
        }
    }

    /// This length, at least 0 (a box size).
    pub fn floored(self) -> Self {
        Self {
            bits: self.bits | FLOOR,
            ..self
        }
    }

    /// The length for a basis in logical pixels.
    pub fn eval(self, basis: f32) -> f32 {
        // The table's lock is released before the expression runs.
        let expr = lock().expr(self.bits);
        let v = expr.map_or(0.0, |e| e.eval(basis));
        let v = if self.bits & NEGATE != 0 { -v } else { v } + self.add;
        if self.bits & FLOOR != 0 {
            v.max(0.0)
        } else {
            v
        }
    }

    /// The tree's use of this length with `scale` device pixels per logical
    /// pixel (`taffy::tree::calc_term_handle`); `None` for a freed slot.
    pub fn term(self, scale: f32) -> Option<taffy::tree::CalcTerm> {
        Some(taffy::tree::CalcTerm {
            expr: lock().expr(self.bits)?,
            scale,
            negate: self.bits & NEGATE != 0,
            add: self.add,
            floor: self.bits & FLOOR != 0,
        })
    }

    /// The table slot, for display.
    pub fn slot(self) -> u32 {
        self.bits & SLOT
    }

    /// Entries the process table holds (live or waiting idle).
    pub fn held() -> usize {
        lock().held()
    }
}

impl std::ops::Neg for MathLength {
    type Output = Self;

    fn neg(self) -> Self {
        debug_assert!(self.bits & FLOOR == 0, "a negation after the floor");
        Self {
            bits: self.bits ^ NEGATE,
            add: -self.add,
        }
    }
}

#[cfg(test)]
impl MathLength {
    /// Whether this length still names a live entry (its slot holds the
    /// generation it was made with).
    fn is_live(self) -> bool {
        let table = lock();
        let at = (self.bits & SLOT) as usize;
        table.slots.get(at).is_some_and(|s| s.is_some()) && table.gens[at] == self.bits & GEN
    }
}

/// The leases of the math lengths of a style (`Style::math_leases`). They
/// are ownership, not a value: any two compare equal, so a style's equality
/// and its serialized form stay those of its lengths.
#[derive(Clone, Default)]
pub struct MathLeases(Option<Arc<[MathLease]>>);

impl MathLeases {
    fn new(leases: Vec<MathLease>) -> Self {
        Self((!leases.is_empty()).then(|| leases.into()))
    }

    /// Whether it holds no lease.
    pub fn is_empty(&self) -> bool {
        self.0.is_none()
    }

    /// Both sets of leases (a style built in more than one step).
    pub fn merged(self, other: Self) -> Self {
        match (self.0, other.0) {
            (Some(a), Some(b)) => Self(Some(a.iter().chain(b.iter()).cloned().collect())),
            (a, b) => Self(a.or(b)),
        }
    }
}

impl PartialEq for MathLeases {
    fn eq(&self, _: &Self) -> bool {
        true
    }
}

impl std::fmt::Debug for MathLeases {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "MathLeases({})", self.0.as_ref().map_or(0, |l| l.len()))
    }
}

impl serde::Serialize for MathLeases {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_unit()
    }
}

impl<'de> serde::Deserialize<'de> for MathLeases {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        <()>::deserialize(deserializer).map(|()| Self::default())
    }
}

impl schemars::JsonSchema for MathLeases {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "MathLeases".into()
    }

    fn json_schema(_generator: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({ "type": "null" })
    }
}

#[cfg(test)]
#[path = "math_length_tests.rs"]
mod tests;
