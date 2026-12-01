//! Корневой поток с повтором: заместители и записи его блочных детей.

use super::plain::edges_free;
use super::{Counters, FlowKey, FlowReuse, Root};
use crate::dom::Element;
use crate::layout::options::RenderOpts;
use crate::style::computed::BoxStyle;
use gpui::AnyElement;
use std::rc::Rc;

mod far;
mod held;
pub(crate) mod mark;
mod replay;
mod skip;
mod substitute;
use mark::{Mark, mark_of};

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
}

impl FlowReuse {
    /// Занять поток контейнера `inherited`, если это корневой поток этого
    /// документа (`body` или начальный содержащий блок снятых обёрток) в
    /// обычной сборке: без фрагментации, обрезки строк, руби и отложенных
    /// внепоточных сборок. Ключ, отличный от прошлой сборки, сбрасывает записи.
    pub fn claim(
        self: &Rc<Self>,
        nodes: &[crate::dom::Node],
        inherited: &BoxStyle,
        opts: &RenderOpts,
    ) -> Option<FlowCx> {
        let cx = &opts.cx;
        let plain = cx.contracts.document_root == Some(self.doc)
            && cx.fragmentation.lines.is_none()
            && cx.clamp.input.is_none()
            && cx.ruby.base.is_none()
            && cx.inline.trim_requests.is_empty()
            && cx.position.oof_identities.is_none();
        let target = match self.root {
            Root::Body { body, .. } => inherited.self_node == body,
            // Стиль начального содержащего блока есть только у корня.
            Root::TopLevel => inherited.reset_context.icb,
            Root::Viewport { flow } => (nodes.as_ptr() as usize, nodes.len()) == flow,
        };
        if !target || !plain || self.claimed.replace(true) {
            return None;
        }
        let (html, body) = match self.root {
            Root::Body { html, .. } => (
                match html {
                    Some(_) => Some(self.seen.0.get()?.clone()),
                    None => None,
                },
                Some(self.seen.1.get()?.clone()),
            ),
            Root::TopLevel | Root::Viewport { .. } => (None, None),
        };
        let key = FlowKey {
            root: opts.root_style(),
            html,
            body,
            constraints: cx.constraints.clone(),
            viewport: opts.viewport,
            text: opts.text.clone(),
            normal_line_height: opts.normal_line_height,
            fonts: cx.doc().values.font_generation(),
        };
        let key = Rc::new(key);
        // Первая сборка документа ничего не пишет: её кадр и так самый дорогой
        // (каскад, шейпинг), а устоявшийся поток видно только со второй сборки
        // с тем же ключом.
        let last = if self.again {
            self.store.prev.borrow().clone()
        } else {
            let last = self.store.last.replace(Some(key.clone()));
            self.store.prev.replace(last.clone());
            last
        };
        // A key whose boxes a rebuild compared and dropped (`Store::rebase`)
        // takes the rebuild's verdict on their paint-only values.
        let last_exact = last.as_ref().map(|last| {
            last.same_paint(&key) && !(last.stripped(&key) && self.store.repainted_roots.get())
        });
        // Without a last key after a rebuild (a store started over by a
        // restyle) the replay records answer by their own keys
        // (`ReplayRecord::fits`); a fresh document has none.
        let unknown = last.is_none() && self.store.rebased.get();
        let (settled, resized, settled_outside_widths) = match last {
            Some(last) => (
                last.same(&key),
                last.same_except_width(&key),
                last.same_outside_widths(&key),
            ),
            None => (false, false, false),
        };
        // After a paint-only change of the root boxes the replays stay for the
        // blocks that paint nothing in an inherited colour (`unread_color`),
        // but none is recorded for the next frame.
        let keep_replays = settled_outside_widths || unknown;
        let settled_outside_widths = settled_outside_widths && last_exact != Some(false);
        let wm = inherited.wm();
        let resized = !settled && resized && !wm.rtl() && !wm.vertical();
        let warm = if self.again {
            // Записи уже сверены первой сборкой кадра.
            self.store.warm.get()
        } else {
            if resized {
                // Записи, чья раскладка от ширины не зависит, годны и при новой.
                self.store.keep_width_independent(&key);
            } else if !settled {
                // Записи другого ключа не подойдут, а держат стили кадра записи.
                self.store.reset();
            }
            if !keep_replays {
                self.store.reset_replays(true);
            }
            let warm = self.store.settled.replace(settled) && settled;
            self.store.warm.set(warm);
            warm
        };
        self.resized.set(resized);
        let edges = match self.root {
            Root::Body { .. } => edges_free(key.html.as_ref()) && edges_free(key.body.as_ref()),
            Root::TopLevel | Root::Viewport { .. } => false,
        };
        Some(FlowCx {
            reuse: self.clone(),
            key,
            settled,
            resized,
            edges,
            settled_outside_widths,
            warm,
            restyled: self.store.restyled.get(),
            recolour: self.store.restyled.get() || keep_replays && !settled_outside_widths,
            floats: std::cell::Cell::new(false),
        })
    }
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
    pub fn built(&self, n: &crate::dom::Node) {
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
