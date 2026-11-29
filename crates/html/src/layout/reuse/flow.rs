//! A flow with reuse (the root one or a nested one, `nested`): the stand-ins
//! and records of its block children.

use super::{Counters, FlowKey, FlowReuse};
use crate::dom::Element;
use crate::layout::options::RenderOpts;
use gpui::AnyElement;
use std::rc::Rc;

mod claim;
mod far;
mod held;
pub(crate) mod mark;
mod replay;
mod skip;
mod substitute;
use mark::{Mark, mark_of};

/// A flow claimed for reuse by this build.
pub(crate) struct FlowCx {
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
    /// The flow of a block below the root flow (`nested`): its options may
    /// track widths for an outer record already, so each child tracks its own.
    nested: bool,
}

impl FlowCx {
    /// Block `e` is built in a run of restyles (`Store::restyled`) or was
    /// itself restyled by the last rebuild (`Store::restyled_blocks`): it is
    /// recorded only for a recolour.
    fn restyled(&self, e: &Element) -> bool {
        self.restyled || self.reuse.store.restyled_block(e.node_id)
    }

    /// Ребёнок `n` собран (или ушёл в анонимный абзац): запомнить флоаты,
    /// выходящие за его край (`plain::escaping_floats`); флоаты внутри корня
    /// контекста форматирования следующих детей не трогают.
    pub(crate) fn built(&self, n: &crate::dom::Node) {
        if let crate::dom::Node::Element(e) = n
            && !self.floats.get()
            && super::plain::escaping_floats(e)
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
        let now = mark_of(opts, out.len());
        let single = !self.floats.get()
            && e.node_id != 0
            && now.out == mark.out + 1
            && now.outlines == mark.outlines
            && now.coordinates == mark.coordinates
            && now.late == mark.late
            && now.queued == mark.queued
            && out.last().is_some_and(|el| el.paint_metadata().is_none());
        if !single {
            return;
        }
        if self.restyled(e) {
            // A run of restyles records only the replays of blocks that paint
            // nothing in their colour: a recolour replays them (`unread_color`).
            self.record_replay(e, mark, now.start, opts, out);
            return;
        }
        if (self.settled || self.resized) && (!edge || self.edges) {
            mark.skip_origin = super::plain::skip_origin(e, opts.cx.vcx());
        }
        let skip_at = mark
            .skip_origin
            .and_then(|origin| self.record_skip(e, &mark, now.start, origin, opts, out));
        let skip = skip_at.is_some();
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
