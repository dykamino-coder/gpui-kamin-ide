//! Plans of float band hosts kept across frames (`FlowReuse::band_plan`).
//!
//! A band host's plan (every kid's place and size at one inline size) is a
//! function of the host's subtree values but for paint-only ones, its box
//! style and a few scalars of its context. A frame that builds the host again
//! with all of them equal takes the plan and probes no kid (Blink
//! `LayoutBox::CachedLayoutResult`; Gecko keeps reflow output until dirty).
//! The subtree compare is the box records' value compare
//! (`Source::same_layout`): an edit below the host, a script mutation
//! included, gives new values; the images the plan read hold their state
//! (`ImageStore::replay_reads`). A plan is kept without its frame's elements.

use super::{FlowReuse, Source};
use crate::dom::Element;
use crate::layout::float::BandWork;
use crate::layout::options::RenderOpts;
use crate::style::computed::BoxStyle;
use std::any::Any;
use std::cell::Cell;
use std::collections::HashMap;
use std::rc::Rc;

mod host;
use host::{identity, plain, settled};

/// Plans kept per host: the widths a window alternates between.
const WIDTHS: usize = 8;

type Reads = Box<[crate::resources::images::store::ImageRead]>;

/// A kept plan: its context, inline size, the plan and the images it read.
type KeptPlan = (Scalars, f32, Rc<dyn Any>, Reads);

/// The kept plans of one document, by host node.
#[derive(Default)]
#[test_pub(item, fields(work))]
pub(crate) struct BandPlans {
    map: Cell<HashMap<u64, Rc<Entry>>>,
    /// `Store::builds` of the last pruning.
    pruned: Cell<u64>,
    pub(crate) work: Rc<BandWork>,
}

/// The scalars of a host's context its kids' layout reads.
#[derive(Clone, PartialEq)]
struct Scalars {
    viewport: (f32, f32),
    widths: (Option<f32>, Option<f32>),
    avail_h: Option<f32>,
    cell_bfc: bool,
    normal_line_height: f32,
    fonts: u64,
}

struct Entry {
    source: Source,
    inherited: BoxStyle,
    text: gpui::TextStyle,
    /// Plans by context and inline size, each with the images it read; oldest first.
    plans: Cell<Vec<KeptPlan>>,
    /// The host's min/max-content pair and its context.
    intrinsic: Cell<Option<(Scalars, (f32, f32))>>,
    /// `Store::builds` of the last build that took it.
    seen: Cell<u64>,
}

/// One build's handle on the kept plans of a host.
pub(crate) struct KeptBand {
    entry: Rc<Entry>,
    scalars: Scalars,
    doc: Rc<crate::document::state::DocState>,
    work: Rc<BandWork>,
}

impl BandPlans {
    /// No plan holds (`Store::reset_replays`).
    pub(super) fn reset(&self) {
        self.map.take();
    }

    fn with<R>(&self, f: impl FnOnce(&mut HashMap<u64, Rc<Entry>>) -> R) -> R {
        let mut map = self.map.take();
        let out = f(&mut map);
        self.map.set(map);
        out
    }
}

impl FlowReuse {
    /// The kept plans of band host `e` styled `inherited`: the entry of an
    /// earlier build if the host and its context are the same, else a new one.
    pub(crate) fn band_plan(
        &self,
        e: &Element,
        inherited: &BoxStyle,
        opts: &RenderOpts,
    ) -> Option<KeptBand> {
        if !plain(opts) {
            crate::work::add!(BandPlanNotPlain, 1);
            return None;
        }
        let Some(id) = identity(e) else {
            crate::work::add!(BandPlanAnonymous, 1);
            return None;
        };
        let plans = &self.store.band_plans;
        let epoch = self.store.builds.get();
        if plans.pruned.replace(epoch) != epoch {
            let live = |e: &Rc<Entry>| e.seen.get().saturating_add(2) >= epoch;
            plans.with(|map| map.retain(|_, e| live(e)));
        }
        let scalars = Scalars {
            viewport: opts.viewport,
            widths: opts.cx.constraints.key_widths(),
            avail_h: opts.cx.constraints.avail_h,
            cell_bfc: opts.cx.constraints.cell_bfc,
            normal_line_height: opts.normal_line_height,
            fonts: opts.cx.doc().values.font_generation(),
        };
        let kept = plans.with(|map| map.get(&id).cloned());
        let existed = kept.is_some();
        let entry = match kept.filter(|k| {
            k.text == opts.text && k.inherited.same_box_values(inherited) && k.source.same_layout(e)
        }) {
            Some(entry) => entry,
            None if !settled(e) => {
                crate::work::add!(BandPlanUnsettled, 1);
                return None;
            }
            None => {
                if existed {
                    crate::work::add!(BandPlanChanged, 1);
                }
                let entry = Rc::new(Entry {
                    source: self.shells.source(e),
                    inherited: inherited.clone(),
                    text: opts.text.clone(),
                    plans: Cell::default(),
                    intrinsic: Cell::default(),
                    seen: Cell::new(epoch),
                });
                plans.with(|map| map.insert(id, entry.clone()));
                entry
            }
        };
        entry.seen.set(epoch);
        Some(KeptBand {
            entry,
            scalars,
            doc: opts.cx.doc().clone(),
            work: plans.work.clone(),
        })
    }
}

impl KeptBand {
    pub(crate) fn work(&self) -> &Rc<BandWork> {
        &self.work
    }

    #[cfg(any(test, feature = "engine-test-support"))]
    fn made(&self) {
        self.work.probes.set(self.work.probes.get() + 1);
    }

    /// The kept plans of this context whose images hold their state.
    pub(crate) fn plans(&self) -> Vec<Rc<dyn Any>> {
        let values = &self.doc.values;
        // Between take and set no code reaches the entry.
        let mut plans = self.entry.plans.take();
        let mine = |s: &Scalars| *s == self.scalars;
        plans.retain(|(s, _, _, reads)| !mine(s) || values.replay_image_reads(reads));
        let out: Vec<_> = plans
            .iter()
            .filter(|(s, ..)| mine(s))
            .map(|(_, _, plan, _)| plan.clone())
            .collect();
        if out.is_empty() && !plans.is_empty() {
            crate::work::add!(BandPlanNoWidth, 1);
        }
        self.entry.plans.set(plans);
        out
    }

    pub(crate) fn intrinsic(&self) -> Option<(f32, f32)> {
        let kept = self.entry.intrinsic.take();
        let sizes = kept
            .as_ref()
            .filter(|(s, _)| *s == self.scalars)
            .map(|(_, sizes)| *sizes);
        self.entry.intrinsic.set(kept);
        sizes
    }

    pub(crate) fn keep_intrinsic(&self, sizes: (f32, f32)) {
        #[cfg(any(test, feature = "engine-test-support"))]
        self.made();
        self.entry
            .intrinsic
            .set(Some((self.scalars.clone(), sizes)));
    }

    /// Where the image log stands before a plan is made (`keep`).
    pub(crate) fn mark(&self) -> usize {
        self.doc.values.image_log_mark(false)
    }

    /// Keep `plan`, made at inline size `width` from image log position `at`.
    pub(crate) fn keep(&self, width: f32, plan: Rc<dyn Any>, at: usize) {
        crate::work::add!(BandPlansKept, 1);
        #[cfg(any(test, feature = "engine-test-support"))]
        self.made();
        let reads = self.doc.values.images.borrow().reads_since(at);
        let mut plans = self.entry.plans.take();
        plans.retain(|(s, w, ..)| !(*w == width && *s == self.scalars));
        if plans.len() == WIDTHS {
            plans.remove(0);
        }
        plans.push((self.scalars.clone(), width, plan, reads));
        self.entry.plans.set(plans);
    }
}
