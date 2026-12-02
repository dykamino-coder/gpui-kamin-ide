//! Корневой поток с повтором: заместители и записи его блочных детей.

use super::{Counters, FlowKey, FlowReuse};
use crate::dom::Element;
use crate::layout::options::RenderOpts;
use gpui::AnyElement;
use std::rc::Rc;

mod claim;
mod far;
mod held;
pub(crate) mod mark;
mod refusal;
mod replay;
mod seat;
mod skip;
mod substitute;
use mark::{Mark, mark_of};
pub(super) use seat::{FlowState, Seats};

/// Поток `body`, занятый повтором в этой сборке.
pub struct FlowCx {
    reuse: Rc<FlowReuse>,
    key: Rc<FlowKey>,
    /// Уже собранный ребёнок потока содержит флоат: раскладка следующих
    /// зависит не только от ключа.
    floats: std::cell::Cell<bool>,
    /// Ключ равен ключу прошлой сборки: записывать детей.
    settled: bool,
    /// Ключ отличается от прошлого только шириной потока слева направо
    /// (`FlowKey::same_except_width`): записывать и замещать детей, чья
    /// раскладка от ширины не зависит (`width`).
    resized: bool,
    /// Крайние дети потока замещаемы: их базовые линии не читают (`edges_free`).
    edges: bool,
    /// Ключ прошлой сборки тот же вне ширин: записывать детей для повтора
    /// с их поддеревом раскладки (`replay`).
    settled_outside_widths: bool,
    /// Прошлая сборка тоже была устоявшейся: дальние блоки уже записаны.
    warm: bool,
    /// The rebuild before this build dropped records (`Store::restyled`):
    /// no child is wrapped for recording.
    restyled: bool,
    /// A run of restyles, or a flow whose root boxes changed paint-only
    /// values or are unknown: children are recorded for replay only if they
    /// paint nothing in their colour (`mark::recolour_worth_recording`).
    recolour: bool,
    /// The flow keeps records of its children. A flow of a grid or flex
    /// container or of a stacking context only offers its children seats
    /// (`Seat::records`): its children are placed by another layout or
    /// paint in its layer, so no record of one stands in for it, while the
    /// block flows inside them are flows like any other.
    records: bool,
    /// Why the last child asked for a stand-in got none (`BUILT`): counted
    /// when it is built (`mark`).
    declined: std::cell::Cell<Option<usize>>,
}

impl FlowCx {
    /// Block `e` is built in a run of restyles (`Store::restyled`) or was
    /// itself restyled by the last rebuild (`Store::restyled_blocks`): it is
    /// recorded only for a recolour.
    fn restyled(&self, e: &Element) -> bool {
        self.restyled || self.reuse.store.restyled_block(e.node_id)
    }

    /// Ребёнок `n` собран (или ушёл в анонимный абзац): запомнить, что его
    /// флоаты достают следующих детей потока (`floats_reach_later`).
    pub fn built(&self, n: &crate::dom::Node) {
        if let crate::dom::Node::Element(e) = n
            && !self.floats.get()
            && floats_reach_later(e)
        {
            self.floats.set(true);
        }
    }

    /// Обернуть только что собранный элемент ребёнка `e` записями, если его
    /// сборка дала ровно один элемент: записью пропуска и повтора на месте
    /// (`recorder`), если сборка инертна, далёкой записью (`far`) и записью
    /// повтора с поддеревом раскладки (`replay`), если они могут пригодиться.
    /// Its step-8 wrapper goes on afterwards (`held`).
    fn record_built(
        &self,
        e: &Element,
        edge: bool,
        mut mark: Mark,
        opts: &RenderOpts,
        out: &mut Vec<AnyElement>,
    ) {
        use super::stats::refusal;
        // A host of a nested flow is recorded through its children (`FlowCx::seat`).
        if mark.hosted || !self.records {
            return;
        }
        let now = mark_of(opts, out.len());
        if let Some(why) = self.not_single(e, &mark, &now, out) {
            self.refuse(why);
            return;
        }
        if self.restyled(e) {
            // A run of restyles records only the replays of blocks that paint
            // nothing in their colour: a recolour replays them (`unread_color`).
            self.refuse(const { refusal("refused_restyled") });
            self.record_replay(e, mark, now.start, opts, out);
            return;
        }
        let check = self.skip_check(e, edge, opts);
        mark.skip_origin = check.ok();
        let skip_at = mark
            .skip_origin
            .and_then(|origin| self.record_skip(e, &mark, now.start, origin, opts, out));
        let skip = skip_at.is_some();
        match check.err() {
            Some(why) => self.refuse(why),
            None if !skip => self.refuse(const { refusal("refused_skip_declined") }),
            None => {}
        }
        // Блок, обёрнутый для пропуска, не пишется для повтора:
        // - первой устоявшейся сборкой: она собирает весь поток, а ближние
        //   блоки для повтора запишет следующая (`mark::replay_worth_recording`);
        // - сборкой при новой ширине: она оборачивает лишь блоки фиксированной
        //   ширины или растянутые (`width_recordable`); первых при любой
        //   ширине заменит заместитель, вторых повтор не пишет
        //   (`plain::fills_width`);
        // - тёплой устоявшейся сборкой, если блок заполняет ширину или его
        //   прошлая запись повтора читала её снаружи: такая запись годна
        //   лишь при тех же ширинах, где блок заменит заместитель. Иначе она
        //   нужна первому кадру другой ширины, если `width::independent` не
        //   доказал независимость.
        // Исключение в двух последних случаях — блок, прошлая обёртка
        // которого записи пропуска не дала (`Store::unrecorded`).
        let store = &self.reuse.store;
        let same_widths_only = || super::plain::fills_width(e) || store.reads_widths(e.node_id);
        let skipped = skip
            && (self.settled && !self.warm
                || !store.unrecorded(e.node_id)
                    && (self.resized || self.settled && same_widths_only()));
        self.record_far(e, &mark, now.start, skip_at, out);
        if !skipped {
            self.record_replay(e, mark, now.start, opts, out);
        }
    }
}

/// Floats of the built child `e` of a flow change the layout of its later
/// children. CSS 2.1 §9.5 (css2 Overview.bs «floats»): a block after a float
/// is placed as if the float did not exist, but its line boxes next to the
/// float's margin box are shortened, so the later blocks depend on every
/// float that reaches below their top (Blink: `layout_utils.cc`
/// `MaySkipLayoutWithinBlockFormattingContext`, a cached block is reused only
/// when its BFC block offset is at or below the clearance offset of the
/// exclusion space; Gecko: `nsBlockFrame::PropagateFloatDamage`, a line that
/// intersects float damage is reflowed). This layout gives every float of a
/// block container to a band host together with all content after it that
/// may flow beside it (`float::wrap::wrap_floats`: the run's tail up to the
/// next float, or the blocks after a block with floats, `band_host_nested`),
/// and the host's box holds its floats (`BandFlow::new` contains them unless
/// `inflow_height`). So a later child of a flow follows a float only below
/// the box that holds it, and its layout depends on no float. Floats get out
/// of a child's box only:
/// - from a host sized by its in-flow content alone (`inflow_height`) or from
///   a block whose floats reach nothing after it (`float_tail`): set only on
///   the last boxes of their context, kept here for a later child all the same;
/// - from a float not lowered into a host, or from inline content, whose
///   floats a paragraph places: the CSS rule above, as before.
fn floats_reach_later(e: &Element) -> bool {
    if e.marks.shape_flow.is_some() {
        return e.marks.inflow_height;
    }
    if !super::plain::escaping_floats(e) {
        return false;
    }
    let floating = e
        .style
        .used()
        .reset_box_layout
        .float
        .is_some_and(|f| f != 0);
    floating
        || !crate::layout::box_kind::block_level_in_flow(e)
        || e.style.used().reset_context.float_tail
}
