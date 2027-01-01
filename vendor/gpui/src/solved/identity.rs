//! KaminIDE patch: the identity of layout requests while a window records or
//! serves solved layouts (`crate::solved`). A request is named by where it is
//! made, not by when: the scope it is made in and its ordinal there.
//!
//! Scopes nest on this thread: a host names one (`with_layout_identity`, the
//! HTML engine passes a DOM node), an element running a phase opens one from
//! its own identity (elements a host makes lazily in prepaint are named from
//! the element that makes them), and a measure function runs in a scope of its
//! own, so probes inside measures never name what a frame lays out outside
//! them. An element's identity is its scope and creation ordinal; a request's
//! is the requesting scope and request ordinal. A key entered again in the
//! same scope instance (a box in two fragments) gets the next free name.
//! Sibling host scopes do not shift each other; elements a parent makes in
//! its own scope are numbered by creation, so a missing or added one renames
//! the later ones and their descendants (spd1 DESIGN-STRUCT 1b replaces the
//! path with box, fragment and local ordinal).

use gpui_util::collections::FxHashSet;
use std::cell::{Cell, RefCell};

#[derive(Clone, Copy)]
struct Scope {
    hash: u64,
    /// What names an element made here: a host's own key, else `hash`.
    key: u64,
    created: u32,
    requested: u32,
    /// The scope is a measure run or lies within one.
    measure: bool,
}

thread_local! {
    static ON: Cell<bool> = const { Cell::new(false) };
    static STACK: RefCell<Vec<Scope>> = const { RefCell::new(Vec::new()) };
    /// The scope names entered in this frame: a repeated entry takes the next.
    static ENTERED: RefCell<FxHashSet<u64>> = RefCell::new(FxHashSet::default());
    static MEASURES: Cell<u64> = const { Cell::new(0) };
}

const ROOT: u64 = 0x6b61_6d69_6e5f_7230;
const REQUEST: u64 = 0x7265_7175_6573_7400;
const MEASURE: u64 = 0x6d65_6173_7572_6500;
const HOST: u64 = 0x686f_7374_5f6b_6579;

/// The phase of an element whose scope names what it makes and requests.
#[derive(Clone, Copy)]
pub(crate) enum Phase {
    Request = 1,
    Prepaint = 2,
    Paint = 3,
}

/// One step of SplitMix64 over `a` and `b`; never 0, the absence of a name.
pub(crate) fn mix(a: u64, b: u64) -> u64 {
    let mut h = a ^ b.wrapping_add(0x9e37_79b9_7f4a_7c15).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    h ^= h >> 30;
    h = h.wrapping_mul(0x94d0_49bb_1331_11eb);
    h ^= h >> 31;
    h.max(1)
}

/// The naming of one frame. Naming ends when it drops, however the frame
/// ends (drawn, a host left the mode during it, a panic unwound it): naming
/// that outlived its frame would name every later frame of the thread, grow
/// `ENTERED` without bound and make measures of plain frames look like
/// recording measures (`solved_layout_measure`).
#[must_use = "naming ends when this is dropped"]
pub(crate) struct FrameNames(());

impl Drop for FrameNames {
    fn drop(&mut self) {
        end_frame();
    }
}

/// Name requests until the returned guard drops (a window draws in a
/// solved-layout mode).
pub(crate) fn begin_frame() -> FrameNames {
    ON.with(|on| on.set(true));
    STACK.with(|s| {
        let mut s = s.borrow_mut();
        s.clear();
        s.push(Scope { hash: ROOT, key: ROOT, created: 0, requested: 0, measure: false });
    });
    ENTERED.with(|e| e.borrow_mut().clear());
    MEASURES.with(|m| m.set(0));
    FrameNames(())
}

/// Stop naming. It may run while a panic unwinds out of a borrow of the
/// state, so it never borrows what is borrowed: the next frame clears that.
fn end_frame() {
    ON.with(|on| on.set(false));
    STACK.with(|s| {
        if let Ok(mut s) = s.try_borrow_mut() {
            s.clear();
        }
    });
    ENTERED.with(|e| {
        if let Ok(mut e) = e.try_borrow_mut() {
            *e = FxHashSet::default();
        }
    });
}

/// Whether requests are named now.
pub(crate) fn on() -> bool {
    ON.with(Cell::get)
}

fn next(f: impl FnOnce(&mut Scope) -> u64) -> u64 {
    if !on() {
        return 0;
    }
    STACK.with(|s| s.borrow_mut().last_mut().map_or(0, f))
}

/// The origin of an element made now: the innermost scope's key and the
/// element's ordinal there (0 while nothing is named). Its identity is given
/// where it is first requested (`named`): a host may make an element in one
/// phase of one frame and in another phase of the next.
pub(crate) fn element() -> u64 {
    next(|scope| {
        scope.created += 1;
        mix(scope.key, u64::from(scope.created))
    })
}

/// The identity of an element of origin `origin` requested now: its origin
/// within the requesting scope, the next free name when taken (an element
/// made outside a frame takes the scope's next ordinal).
pub(crate) fn named(origin: u64) -> u64 {
    if !on() {
        return 0;
    }
    let seed = next(|scope| {
        let origin = if origin == 0 {
            scope.created += 1;
            mix(scope.key, u64::from(scope.created))
        } else {
            origin
        };
        mix(scope.hash, origin)
    });
    ENTERED.with(|e| {
        let mut e = e.borrow_mut();
        (0u64..).map(|k| mix(seed, k)).find(|h| e.insert(*h)).unwrap_or(seed)
    })
}

/// The identity of a layout request made now (0 while nothing is named).
pub(crate) fn request() -> u64 {
    next(|scope| {
        scope.requested += 1;
        mix(scope.hash ^ REQUEST, u64::from(scope.requested))
    })
}

/// A scope entered on this thread; leaving drops it.
pub(crate) struct Entered(());

impl Drop for Entered {
    fn drop(&mut self) {
        STACK.with(|s| s.borrow_mut().pop());
    }
}

/// Enter the scope `seed` names (the next free name when taken); elements
/// made in it are named from `key`, or from the scope's name.
fn enter(seed: u64, key: Option<u64>) -> Entered {
    enter_in(seed, key, false)
}

/// `enter`, `measure`: the scope is a measure run (inherited by what it holds).
fn enter_in(seed: u64, key: Option<u64>, measure: bool) -> Entered {
    let hash = ENTERED.with(|e| {
        let mut e = e.borrow_mut();
        (0u64..).map(|k| mix(seed, k)).find(|h| e.insert(*h)).unwrap_or(seed)
    });
    let key = key.unwrap_or(hash);
    STACK.with(|s| {
        let mut s = s.borrow_mut();
        let measure = measure || s.last().is_some_and(|scope| scope.measure);
        s.push(Scope { hash, key, created: 0, requested: 0, measure });
    });
    Entered(())
}

/// The scope a host named (`enter_layout_identity`), left when dropped.
#[must_use = "the scope is left when this is dropped"]
pub struct LayoutIdentity(#[allow(dead_code)] Option<Entered>);

/// Enter the scope `key` names within the current one: what is made and
/// requested until the guard drops is named from it. Guards drop in reverse
/// order of entry (a depth-first build may hold one across its awaits).
/// Without a solved-layout mode it does nothing.
pub fn enter_layout_identity(key: u64) -> LayoutIdentity {
    if !on() {
        return LayoutIdentity(None);
    }
    let parent = STACK.with(|s| s.borrow().last().map_or(ROOT, |scope| scope.hash));
    LayoutIdentity(Some(enter(mix(parent, key), Some(mix(HOST, key)))))
}

/// Whether a measure function of a window recording solved layouts runs now.
/// A served frame runs no measure, so what a measure's build leaves for the
/// frame's later builds to reuse (a kept paragraph, a flow replay) would make
/// the recorded frame build differently from the served one: a host keeps
/// such side outputs out of a measure while this holds.
pub fn solved_layout_measure() -> bool {
    on() && STACK.with(|s| s.borrow().last().is_some_and(|scope| scope.measure))
}

/// Run `f` in the scope `key` names within the current one
/// (`enter_layout_identity`).
pub fn with_layout_identity<R>(key: u64, f: impl FnOnce() -> R) -> R {
    let _scope = enter_layout_identity(key);
    f()
}

/// The scope of an element's phase, if it has an identity.
pub(crate) fn enter_phase(element: u64, phase: Phase) -> Option<Entered> {
    (element != 0 && on()).then(|| enter(mix(element, phase as u64), None))
}

/// The scope of one measure function run: never served, never shifting the
/// names of what is laid out outside measures.
pub(crate) fn enter_measure() -> Option<Entered> {
    on().then(|| {
        let n = MEASURES.with(|m| {
            m.set(m.get() + 1);
            m.get()
        });
        enter_in(mix(MEASURE, n), None, true)
    })
}

/// How many scope and element names this thread holds for the frame.
#[cfg(test)]
pub(crate) fn entered_len() -> usize {
    ENTERED.with(|e| e.borrow().len())
}

#[cfg(test)]
mod tests;
