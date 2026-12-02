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
//! same scope instance (a box in two fragments) gets the next free name, so
//! siblings missing from a frame shift nothing.

use collections::FxHashSet;
use std::cell::{Cell, RefCell};

#[derive(Clone, Copy)]
struct Scope {
    hash: u64,
    /// What names an element made here: a host's own key, else `hash`.
    key: u64,
    created: u32,
    requested: u32,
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

/// Name requests from here on (a window draws in a solved-layout mode).
pub(crate) fn begin_frame() {
    ON.with(|on| on.set(true));
    STACK.with(|s| {
        let mut s = s.borrow_mut();
        s.clear();
        s.push(Scope { hash: ROOT, key: ROOT, created: 0, requested: 0 });
    });
    ENTERED.with(|e| e.borrow_mut().clear());
    MEASURES.with(|m| m.set(0));
}

/// Stop naming: the frame is drawn.
pub(crate) fn end_frame() {
    ON.with(|on| on.set(false));
    STACK.with(|s| s.borrow_mut().clear());
    ENTERED.with(|e| *e.borrow_mut() = FxHashSet::default());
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
    let hash = ENTERED.with(|e| {
        let mut e = e.borrow_mut();
        (0u64..).map(|k| mix(seed, k)).find(|h| e.insert(*h)).unwrap_or(seed)
    });
    let key = key.unwrap_or(hash);
    STACK.with(|s| s.borrow_mut().push(Scope { hash, key, created: 0, requested: 0 }));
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
        enter(mix(MEASURE, n), None)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_follow_scopes_not_the_order_of_siblings() {
        let names = |skip_first: bool| {
            begin_frame();
            let mut made = Vec::new();
            if !skip_first {
                made.push(("a", with_layout_identity(1, element)));
            }
            made.push(("b", with_layout_identity(2, element)));
            made.push(("b again", with_layout_identity(2, element)));
            let out: Vec<_> = made.into_iter().map(|(what, origin)| (what, named(origin), request())).collect();
            end_frame();
            out
        };
        let full = names(false);
        let culled = names(true);
        assert_eq!(full[1].1, culled[0].1, "a missing sibling shifts no element");
        assert_ne!(full[1].1, full[2].1, "a key entered twice gets two names");
        assert_eq!(element(), 0, "outside a frame nothing is named");
    }

    #[test]
    fn an_element_is_named_where_it_is_requested_not_where_it_was_made() {
        let name = |in_measure: bool| {
            begin_frame();
            let origin = if in_measure {
                let _m = enter_measure();
                with_layout_identity(7, element)
            } else {
                with_layout_identity(7, element)
            };
            let name = named(origin);
            end_frame();
            name
        };
        assert_eq!(name(false), name(true));
    }

    #[test]
    fn a_measure_scope_does_not_shift_the_names_around_it() {
        let named = |measure: bool| {
            begin_frame();
            let first = element();
            if measure {
                let _m = enter_measure();
                element();
                request();
            }
            let second = (element(), request());
            end_frame();
            (first, second)
        };
        assert_eq!(named(false), named(true));
    }
}
