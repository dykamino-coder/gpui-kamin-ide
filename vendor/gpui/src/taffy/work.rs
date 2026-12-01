//! KaminIDE patch: the work of this thread's layout engines, the frame tree's
//! and every nested one, for a host's frame journal (`layout_work`). Counts
//! are plain thread-local adds; times read the clock only while a host asks
//! for them (`time_layout_work`), as an engine without a journal reads none.

use std::cell::Cell;
use std::time::Instant;

/// Totals since the thread started; a journal keeps their differences
/// (`LayoutWork::since`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LayoutWork {
    /// Nodes made by a request (not claimed), in new or recycled storage.
    pub nodes_created: u64,
    /// Of `nodes_created`, those in the storage of an unclaimed previous
    /// node (`recycle`).
    pub nodes_recycled: u64,
    /// Previous-pass nodes claimed by a request, with their caches.
    pub nodes_claimed: u64,
    /// Previous-pass nodes claimed in whole subtrees (`claim_subtree`).
    pub nodes_claimed_whole: u64,
    /// Measure function runs for a performed layout of a leaf.
    pub measures_performed: u64,
    /// Measure function runs for a size probe (intrinsic sizing).
    pub measures_probed: u64,
    /// Layout passes (`compute_layout`), of any engine.
    pub layouts: u64,
    /// Temporary engines (`Window::with_nested_layout`), laid out cold,
    /// entered outside any layout pass (a host's request or prepaint).
    pub nested_layouts: u64,
    /// Temporary engines entered within a layout pass (in a measure).
    pub nested_in_layout: u64,
    /// Inclusive times, while timed: layout passes (measures and nested
    /// layouts within included), measure functions, nested engines outside
    /// and within a pass.
    pub layout_ns: u64,
    pub measure_ns: u64,
    pub nested_ns: u64,
    pub nested_in_layout_ns: u64,
    /// Taffy cache lookups (`taffy::kamin_work`).
    pub cache: taffy::kamin_work::CacheLookups,
    /// Measured leaf requests of the frame tree without a layout key: they
    /// are never claimed (`unkeyed_measure_sites` names their hosts).
    pub measured_unkeyed: u64,
    /// Keyed measured leaf requests that claimed no previous leaf.
    pub keyed_unclaimed: u64,
    /// Of `nodes_created`, those of the frame tree requested while a layout
    /// pass runs (by a measure function or a host laying a subtree out).
    pub nodes_created_in_layout: u64,
    /// Of `nodes_created`, those of temporary engines (no frame tree).
    pub nodes_created_nested: u64,
    /// Measured leaf requests of the frame tree while the host vouches for
    /// no keys (`Window::with_layout_keys(false)`).
    pub measured_keys_off: u64,
    /// Nodes a frame-tree pass left to the next one (its request sequence at
    /// `retire`).
    pub nodes_retired: u64,
    /// Passes whose frame tree was dropped instead (`stale`).
    pub stale_drops: u64,
    /// Subtree captures refused (the root was not requested last, or has no
    /// stamp).
    pub captures_refused: u64,
    /// Whole claims refused (`claim_subtree`: the capture is of an older
    /// pass, its root lost the stamp, or a node of it was requested).
    pub whole_claims_refused: u64,
}

impl LayoutWork {
    /// The work from `before` to `self`.
    pub fn since(&self, before: &Self) -> Self {
        let d = |a: u64, b: u64| a.wrapping_sub(b);
        let (c, b) = (&self.cache, &before.cache);
        Self {
            nodes_created: d(self.nodes_created, before.nodes_created),
            nodes_recycled: d(self.nodes_recycled, before.nodes_recycled),
            nodes_claimed: d(self.nodes_claimed, before.nodes_claimed),
            nodes_claimed_whole: d(self.nodes_claimed_whole, before.nodes_claimed_whole),
            measures_performed: d(self.measures_performed, before.measures_performed),
            measures_probed: d(self.measures_probed, before.measures_probed),
            layouts: d(self.layouts, before.layouts),
            nested_layouts: d(self.nested_layouts, before.nested_layouts),
            nested_in_layout: d(self.nested_in_layout, before.nested_in_layout),
            layout_ns: d(self.layout_ns, before.layout_ns),
            measure_ns: d(self.measure_ns, before.measure_ns),
            nested_ns: d(self.nested_ns, before.nested_ns),
            nested_in_layout_ns: d(self.nested_in_layout_ns, before.nested_in_layout_ns),
            cache: taffy::kamin_work::CacheLookups {
                leaf_hits: d(c.leaf_hits, b.leaf_hits),
                leaf_misses: d(c.leaf_misses, b.leaf_misses),
                parent_hits: d(c.parent_hits, b.parent_hits),
                parent_misses: d(c.parent_misses, b.parent_misses),
            },
            measured_unkeyed: d(self.measured_unkeyed, before.measured_unkeyed),
            keyed_unclaimed: d(self.keyed_unclaimed, before.keyed_unclaimed),
            measured_keys_off: d(self.measured_keys_off, before.measured_keys_off),
            nodes_created_in_layout: d(self.nodes_created_in_layout, before.nodes_created_in_layout),
            nodes_created_nested: d(self.nodes_created_nested, before.nodes_created_nested),
            nodes_retired: d(self.nodes_retired, before.nodes_retired),
            stale_drops: d(self.stale_drops, before.stale_drops),
            captures_refused: d(self.captures_refused, before.captures_refused),
            whole_claims_refused: d(self.whole_claims_refused, before.whole_claims_refused),
        }
    }
}

std::thread_local! {
    /// The host call site of the measured leaf being requested
    /// (`measure_site`), and the unkeyed requests by site so far.
    static SITE: Cell<Option<&'static std::panic::Location<'static>>> = const { Cell::new(None) };
    static HOST_SITE: Cell<Option<&'static std::panic::Location<'static>>> = const { Cell::new(None) };
    static UNKEYED: std::cell::RefCell<Vec<(&'static std::panic::Location<'static>, u64)>> =
        const { std::cell::RefCell::new(Vec::new()) };
    static WORK: Cell<LayoutWork> = Cell::new(LayoutWork::default());
    static TIMED: Cell<bool> = const { Cell::new(false) };
    /// Layout passes running now on this thread (nested ones included).
    static PASSES: Cell<u32> = const { Cell::new(0) };
}

/// Run a layout pass: counted, timed while timed, and known as running to
/// the nested engines it enters (`nested`).
pub(crate) fn pass<R>(f: impl FnOnce() -> R) -> R {
    /// Leaves the pass on unwind too (a host catches a panicking pass).
    struct Running;
    impl Drop for Running {
        fn drop(&mut self) {
            PASSES.with(|p| p.set(p.get() - 1));
        }
    }
    let start = start();
    PASSES.with(|p| p.set(p.get() + 1));
    let running = Running;
    let out = f();
    drop(running);
    count(|work| work.layouts += 1);
    spent(start, |work| &mut work.layout_ns);
    out
}

/// Enter a temporary engine: counted and timed by where it is entered.
pub(crate) fn nested<R>(f: impl FnOnce() -> R) -> R {
    let within = PASSES.with(Cell::get) > 0;
    let start = start();
    let out = f();
    if within {
        count(|work| work.nested_in_layout += 1);
        spent(start, |work| &mut work.nested_in_layout_ns);
    } else {
        count(|work| work.nested_layouts += 1);
        spent(start, |work| &mut work.nested_ns);
    }
    out
}

/// The host call site of the next measured leaf request (`Window`'s
/// request methods are `#[track_caller]`).
pub(crate) fn measure_site(site: &'static std::panic::Location<'static>) {
    let site = HOST_SITE.with(Cell::take).unwrap_or(site);
    SITE.with(|s| s.set(Some(site)));
}

/// The host site of an element that requests its measured leaf through a
/// gpui element (`StyledText::new`): it names the next request instead of
/// the gpui line that makes it.
pub(crate) fn host_site(site: &'static std::panic::Location<'static>) {
    HOST_SITE.with(|s| s.set(Some(site)));
}

/// The site `measure_site` named, once: a request made without one (from
/// within gpui) is not attributed to an earlier request's site.
pub(crate) fn take_site() -> Option<&'static std::panic::Location<'static>> {
    SITE.with(Cell::take)
}

/// Count an unkeyed measured leaf request of the frame tree by its site.
pub(crate) fn note_unkeyed(site: Option<&'static std::panic::Location<'static>>) {
    let Some(site) = site else {
        return;
    };
    UNKEYED.with(|sites| {
        let mut sites = sites.borrow_mut();
        match sites.iter_mut().find(|(s, _)| std::ptr::eq(*s, site)) {
            Some((_, n)) => *n += 1,
            None => sites.push((site, 1)),
        }
    });
}

/// Unkeyed measured leaf requests of the frame tree by host call site
/// (`file:line`), totals since the thread started.
pub fn unkeyed_measure_sites() -> Vec<(String, u64)> {
    UNKEYED.with(|sites| {
        (sites.borrow().iter())
            .map(|(site, n)| (format!("{}:{}", site.file(), site.line()), *n))
            .collect()
    })
}

/// Whether a layout pass runs now on this thread.
pub(crate) fn in_pass() -> bool {
    PASSES.with(Cell::get) > 0
}

/// This thread's layout work so far.
pub fn layout_work() -> LayoutWork {
    let mut work = WORK.with(Cell::get);
    work.cache = taffy::kamin_work::cache_lookups();
    work
}

/// Whether the layout work of this thread reads the clock.
pub fn time_layout_work(on: bool) {
    TIMED.with(|t| t.set(on));
}

pub(crate) fn count(f: impl FnOnce(&mut LayoutWork)) {
    WORK.with(|cell| {
        let mut work = cell.get();
        f(&mut work);
        cell.set(work);
    });
}

/// The start of a timed span, if the work is timed.
pub(crate) fn start() -> Option<Instant> {
    TIMED.with(Cell::get).then(Instant::now)
}

/// Add the span from `start` to the time `field` picks.
pub(crate) fn spent(start: Option<Instant>, field: fn(&mut LayoutWork) -> &mut u64) {
    if let Some(start) = start {
        let ns = start.elapsed().as_nanos() as u64;
        count(|work| *field(work) += ns);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_nested_engine_counts_by_where_it_is_entered() {
        let before = super::layout_work();
        super::nested(|| ());
        super::pass(|| super::nested(|| ()));
        let d = super::layout_work().since(&before);
        assert_eq!((d.nested_layouts, d.nested_in_layout, d.layouts), (1, 1, 1));
    }

    #[test]
    fn counts_and_times_add_up_only_while_timed() {
        let before = super::layout_work();
        super::count(|w| w.nodes_created += 2);
        super::spent(super::start(), |w| &mut w.layout_ns);
        let untimed = super::layout_work().since(&before);
        assert_eq!(untimed.nodes_created, 2);
        assert_eq!(untimed.layout_ns, 0, "no clock read without a reader");
        super::time_layout_work(true);
        let start = super::start();
        assert!(start.is_some());
        std::thread::sleep(std::time::Duration::from_millis(1));
        super::spent(start, |w| &mut w.layout_ns);
        super::time_layout_work(false);
        assert!(super::layout_work().since(&before).layout_ns >= 1_000_000);
    }
}
