//! Plans of float band hosts kept across frames (`FlowReuse::band_plan`).
//!
//! A band host's plan (the place and size of every kid at one inline size) is
//! a function of the host's subtree values but for paint-only ones, of the
//! host's box style and of a few scalars of its context. A frame that builds
//! the host again with all of them equal takes the plan as it was and probes
//! no kid; only the kids its holders build near the screen are built. Blink
//! keeps a box's layout result while its constraint space and inputs hold
//! (`LayoutBox::CachedLayoutResult`); Gecko keeps a frame's reflow output
//! until the frame is dirty. Here the subtree compare is the value compare of
//! the box records (`Source::same_layout`): an edit below the host, a script
//! mutation included, gives it new values; the images the plan read hold
//! their state (`ImageStore::replay_reads`). A plan is kept without the
//! elements of its frame: the probes' trees go with the frame that made them.

use super::{FlowReuse, Source};
use crate::dom::Element;
use crate::layout::options::RenderOpts;
use crate::style::computed::BoxStyle;
use std::any::Any;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

/// Plans kept per host: the widths a window alternates between.
const WIDTHS: usize = 8;

type Reads = Box<[crate::resources::images::store::ImageRead]>;

/// The kept plans of one document, by host node.
#[derive(Default)]
pub(crate) struct BandPlans {
    map: Cell<HashMap<u64, Rc<Entry>>>,
    /// `Store::epoch` of the last pruning.
    pruned: Cell<u64>,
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
    plans: RefCell<Vec<(Scalars, f32, Rc<dyn Any>, Reads)>>,
    /// The host's min/max-content pair and its context.
    intrinsic: RefCell<Option<(Scalars, (f32, f32))>>,
    /// `Store::epoch` of the last build that took it.
    seen: Cell<u64>,
}

/// One build's handle on the kept plans of a host.
pub(crate) struct KeptBand {
    entry: Rc<Entry>,
    scalars: Scalars,
    doc: Rc<crate::document::state::DocState>,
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

    #[cfg(test)]
    pub(crate) fn kept(&self) -> usize {
        self.with(|map| map.values().map(|e| e.plans.borrow().len()).sum())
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
        let epoch = self.store.epoch.get();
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
                    plans: RefCell::default(),
                    intrinsic: RefCell::default(),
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
        })
    }
}

impl KeptBand {
    /// The kept plans of this context whose images hold their state.
    pub(crate) fn plans(&self) -> Vec<Rc<dyn Any>> {
        let values = &self.doc.values;
        let mut plans = self.entry.plans.borrow_mut();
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
        out
    }

    pub(crate) fn intrinsic(&self) -> Option<(f32, f32)> {
        let kept = self.entry.intrinsic.borrow();
        kept.as_ref()
            .filter(|(s, _)| *s == self.scalars)
            .map(|(_, sizes)| *sizes)
    }

    pub(crate) fn keep_intrinsic(&self, sizes: (f32, f32)) {
        *self.entry.intrinsic.borrow_mut() = Some((self.scalars.clone(), sizes));
    }

    /// Where the image log stands before a plan is made (`keep`).
    pub(crate) fn mark(&self) -> usize {
        self.doc.values.image_log_mark(false)
    }

    /// Keep `plan`, made at inline size `width` from image log position `at`.
    pub(crate) fn keep(&self, width: f32, plan: Rc<dyn Any>, at: usize) {
        crate::work::add!(BandPlansKept, 1);
        let reads = self.doc.values.images.borrow().reads_since(at);
        let mut plans = self.entry.plans.borrow_mut();
        plans.retain(|(s, w, ..)| !(*w == width && *s == self.scalars));
        if plans.len() == WIDTHS {
            plans.remove(0);
        }
        plans.push((self.scalars.clone(), width, plan, reads));
    }
}
/// A build whose context the scalars describe: no fragmentation, line
/// clamping, ruby, trimmed inline ends or deferred out-of-flow identities.
fn plain(opts: &RenderOpts) -> bool {
    let cx = &opts.cx;
    opts.frag.watch.is_none()
        && cx.fragmentation.lines.is_none()
        && cx.clamp.input.is_none()
        && cx.ruby.base.is_none()
        && cx.inline.trim_requests.is_empty()
        && cx.position.oof_identities.is_none()
}

/// Media whose box takes no size from its loading: both sizes are lengths
/// (an iframe's box never follows its document).
fn sized(e: &Element) -> bool {
    use crate::style::values::value::Len;
    let layout = &e.style.used().reset_box_layout;
    matches!(layout.width, Some(Len::Px(_))) && matches!(layout.height, Some(Len::Px(_)))
}

/// The key of host `e` across builds: its node, or for an anonymous host
/// (the tail a float lifts into a host of its own) the node of its first
/// element child, which no other host holds; the entry's subtree compare
/// still decides.
fn identity(e: &Element) -> Option<u64> {
    if e.node_id != 0 {
        return Some(e.node_id);
    }
    // The depth tells an anonymous host from an anonymous one inside it.
    fn first(e: &Element, depth: u64) -> Option<u64> {
        e.children.iter().find_map(|n| match n {
            crate::dom::Node::Element(c) if c.node_id != 0 => {
                Some(1 << 62 | depth << 54 | c.node_id)
            }
            crate::dom::Node::Element(c) if depth < 32 => first(c, depth + 1),
            // A source text node is in one place of the box tree too.
            crate::dom::Node::Text(t) => t
                .first_source()
                .map(|id| 1 << 61 | depth << 54 | u64::from(id.get())),
            _ => None,
        })
    }
    first(e, 0)
}

/// The subtree lays out from its values alone: no animation, no media whose
/// size follows its loading, no query container.
fn settled(e: &Element) -> bool {
    super::plain::all_elements(e, |e| {
        let context = &e.style.used().reset_context;
        e.anim.is_none()
            && (!matches!(e.tag.as_str(), "video" | "object" | "embed") || sized(e))
            && context.cq_size == (None, None)
            && context.cq_box == (None, None)
    })
}
