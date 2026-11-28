//! Состояние сборки до блочного ребёнка корневого потока (`FlowCx::mark`).

use super::super::Counters;
use crate::dom::Element;
use crate::layout::options::RenderOpts;
use gpui::AnyElement;
use std::rc::Rc;

/// Box `e` has clearance after floats of its flow (CSS 2.1 §9.5.2): its
/// place reads the floats, not only its own layout.
pub(super) fn clears(e: &Element) -> bool {
    e.style
        .used()
        .reset_box_layout
        .clear
        .is_some_and(|c| c != 0)
}

/// Состояние сборки до блочного ребёнка: его сборка должна изменить только
/// счётчики и добавить ровно один элемент.
pub(crate) struct Mark {
    pub(super) start: Counters,
    pub(super) out: usize,
    pub(super) outlines: usize,
    pub(super) coordinates: usize,
    pub(super) late: bool,
    /// Boxes waiting in the open positioning layers (`Positioning::queued`):
    /// a replayed subtree hands none of its boxes to a layer outside it.
    pub(super) queued: usize,
    /// Чтения ширин снаружи сборкой ребёнка (`BoxConstraints::track_widths`).
    pub(super) widths: Option<Rc<std::cell::Cell<bool>>>,
    /// The child's subtree replay record may pay off (`replay_worth_recording`).
    pub(super) replay: bool,
    /// The child may be recorded as a far block (`FlowCx::far_candidate`).
    pub(super) far: bool,
    /// Float horizons of the build before the child (`far::edge`).
    pub(super) horizons: u32,
    /// The child's outside width reads go to the flow's record state
    /// (`FlowReuse::far_widths`): it is built with the flow's own options
    /// recording into it (`FlowCx::child_opts`); `widths` stays empty.
    pub(super) shared_widths: bool,
    /// Counter origin established while classifying the built child for skipping.
    pub(super) skip_origin: Option<super::super::plain::CounterOrigin>,
    /// The paint key of the child's step-8 wrapper, which the flow puts on
    /// outside its records (`FlowCx::record`).
    pub(super) paint_last: Option<u64>,
}

impl super::FlowCx {
    /// Block `e` is built in a run of restyles (`Store::restyled`) or was
    /// itself restyled by the last rebuild (`Store::restyled_blocks`): it is
    /// recorded only for a recolour.
    pub(super) fn restyled(&self, e: &Element) -> bool {
        self.restyled || self.reuse.store.restyled_block(e.node_id)
    }

    /// Child `n` is built (or went into an anonymous paragraph): note the
    /// floats that escape its edge (`plain::escaping_floats`); floats inside a
    /// formatting context root do not reach the next children.
    /// Such floats in an inline run cannot be captured: the build goes blind
    /// for far blocks (`far::edge`).
    pub(crate) fn built(&self, n: &crate::dom::Node) {
        if let crate::dom::Node::Element(e) = n
            && super::super::plain::escaping_floats(e)
        {
            self.floats.set(true);
            self.reuse.horizons.go_blind();
        }
    }

    /// Block `e` is built into `out[from..]`: as `built`, and a single
    /// element with escaping floats becomes a float horizon (`far::edge`).
    pub(crate) fn built_block(&self, e: &Element, from: usize, out: &mut Vec<AnyElement>) {
        if !super::super::plain::escaping_floats(e) {
            return;
        }
        self.floats.set(true);
        if out.len() != from + 1 {
            self.reuse.horizons.go_blind();
            return;
        }
        if let Some(child) = out.pop() {
            out.push(self.reuse.float_edge(child));
        }
    }

    /// Опции сборки ребёнка: с записью чтений ширин, если его записывают. A
    /// child whose replay record keeps its own flag gets its own copy; a far
    /// candidate is built with the flow's own options, which record into the
    /// build's shared flag (cleared by `mark`) until `give_back`, with no copy
    /// (`BoxConstraints::track_widths_in_place`).
    pub(crate) fn child_opts(&self, mark: &Mark, opts: &RenderOpts) -> Option<Box<RenderOpts>> {
        if mark.shared_widths {
            opts.cx
                .constraints
                .track_widths_in_place(self.reuse.clone());
            return None;
        }
        let sink = mark.widths.clone()?;
        Some(opts.inner(|cx| cx.constraints.track_widths(sink)))
    }

    /// The build of the child is over: the flow's options stop recording.
    pub(crate) fn give_back(&self, mark: &Mark, opts: &RenderOpts) {
        if mark.shared_widths {
            opts.cx.constraints.untrack_widths();
        }
    }
}
pub(super) fn mark_of(opts: &RenderOpts, out: usize) -> Mark {
    let paint = &opts.cx.deferred.paint;
    Mark {
        start: Counters::read(&opts.cx),
        out,
        outlines: paint.outlines.borrow().len(),
        coordinates: paint.coordinates.borrow().len(),
        late: opts.cx.position.state.late_pending(),
        queued: opts.cx.position.state.queued(),
        widths: None,
        replay: false,
        far: false,
        horizons: 0,
        shared_widths: false,
        skip_origin: None,
        paint_last: None,
    }
}

impl Mark {
    /// Length of the flow's element list before the child's build.
    pub(crate) fn at(&self) -> usize {
        self.out
    }
}

impl super::FlowCx {
    /// Состояние до сборки ребёнка `e`; с записью чтений ширин, если его
    /// запись повтора может пригодиться (`replay_worth_recording`) или он
    /// может оказаться далёким блоком (`far_worth_recording`).
    pub(crate) fn mark(&self, e: &Element, opts: &RenderOpts, out: usize) -> Mark {
        let mut mark = mark_of(opts, out);
        let restyled = self.restyled(e);
        // A nested flow records far blocks only (`nested`): at the same width its
        // container's content record replays the blocks.
        mark.replay = !self.nested
            && match self.recolour || restyled {
                true => self.recolour_worth_recording(e),
                false => self.replay_worth_recording(e),
            };
        // A build of a run of restyles wraps no child (`FlowCx::record`).
        mark.far = !restyled && self.far_candidate(e, opts);
        mark.horizons = self.reuse.horizons.count();
        if mark.replay {
            mark.widths = Some(Rc::default());
            // Its step-8 wrapper goes on outside the replay recorder.
            opts.cx
                .deferred
                .paint
                .held_paint_last
                .set(crate::layout::cx::deferred::HeldPaintLast::Asked(e.node_id));
        } else if mark.far {
            // Width reads happen during the child's build only, and
            // `record_far` reads the flag right after it.
            self.reuse.far_widths.set(false);
            mark.shared_widths = true;
        }
        mark
    }

    /// A far record of child `e` may serve a later build of the same flow
    /// outside the widths (`far`). Whether the block is far is known only
    /// after its paint; a near one costs the wrapper and a node list.
    pub(super) fn far_worth_recording(&self, e: &Element) -> bool {
        // After a float of the flow a far block is checked against the
        // float's horizon (`far::edge`); a blind build records none.
        self.settled_outside_widths
            && !self.reuse.horizons.blind()
            && !(self.floats.get() && clears(e))
            && !self.reuse.store.banned(e.node_id)
    }

    /// Child `e` is wrapped for a far record after its build: worth it, not
    /// near in its last recording (`Store::far_near`), and its subtree can
    /// be laid out again from kept nodes (`far::far_replayable`). Decided
    /// before the build, so a child that cannot be far costs no width
    /// tracking (`Mark::child_opts`).
    fn far_candidate(&self, e: &Element, opts: &RenderOpts) -> bool {
        self.far_worth_recording(e)
            && !self.reuse.store.far_near(e.node_id)
            && super::super::far::far_replayable(e, opts.cx.vcx())
    }

    /// Запись повтора ребёнка `e` может подойти следующей сборке и окупиться.
    /// Она стоит обёртки, копии элемента, снятия раскладки, prepaint, краски и
    /// заданий строк, а остаётся только у блока возле экрана. Годится она
    /// потоку того же ключа вне ширин, а блок, заполняющий ширину
    /// (`plain::fills_width`) или прочитавший в прошлой записи ширину снаружи,
    /// — ещё и тех же ширин: пока ширины меняются от сборки к сборке, такой
    /// блок не пишется. Первая устоявшаяся сборка собирает весь поток;
    /// блоки, которые она пишет для пропуска (`FlowCx::record`), для повтора
    /// пишет следующая, где дальние уже пропущены и собираются лишь ближние и
    /// изменённые. Так Blink `ShouldCreateSubsequence` кэширует
    /// подпоследовательность только там, где повтор вероятен.
    /// In a run of restyles a replay record pays off for a block that paints
    /// nothing in its colour (`dom::paints_without_color`): the next restyle,
    /// typically a recolour, leaves its frame as it was (Blink keeps the
    /// display items of objects a colour change does not invalidate). Its
    /// record answers by its own key and widths (`ReplayRecord::fits`).
    fn recolour_worth_recording(&self, e: &Element) -> bool {
        !self.floats.get()
            && !self.reuse.store.banned(e.node_id)
            && crate::dom::paints_without_color(e)
    }

    fn replay_worth_recording(&self, e: &Element) -> bool {
        self.settled_outside_widths
            && !self.floats.get()
            && (self.settled
                || !super::super::plain::fills_width(e)
                    && !self.reuse.store.reads_widths(e.node_id))
    }
}
