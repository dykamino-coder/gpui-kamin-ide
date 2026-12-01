//! Claiming a flow for reuse: the root flow of the document, or a nested
//! flow — the children of a block built in a claimed flow (`FlowCx::seat`).
//!
//! A flow keeps records of its children under its key. The root flow's
//! children are the blocks of `body`; when one of them is built (it is near
//! the screen or its subtree cannot be laid out from kept nodes), its own
//! children form a nested flow with a key of its own: the outer key and the
//! built block's box. So reuse reaches the granularity at which a subtree is
//! far from the screen or settled, instead of stopping at a root block that
//! holds the whole page (Blink caches a `LayoutResult` per box, not per root
//! child: `LayoutBox::CachedLayoutResult`).

use super::super::plain::edges_free;
use super::super::{FlowKey, FlowReuse, Root};
use super::FlowCx;
use super::seat::FlowState;
use crate::layout::options::RenderOpts;
use crate::style::computed::BoxStyle;
use std::rc::Rc;

impl FlowReuse {
    /// Занять поток контейнера `inherited`, если это корневой поток этого
    /// документа (`body` или начальный содержащий блок снятых обёрток) или
    /// поток блока, которому предложено место (`FlowCx::seat`), в обычной
    /// сборке: без фрагментации, обрезки строк, руби и отложенных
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
        if !plain {
            return None;
        }
        if let Some(seat) = self.seats.take(inherited.self_node) {
            let key = Rc::new(FlowKey {
                owner: seat.owner,
                outer: Some((seat.outer.clone(), seat.own.clone())),
                html: None,
                body: None,
                ..self.key_parts(opts)
            });
            self.seats.claimed.borrow_mut().push(seat.owner);
            if let Some(host) = cx.doc().boxes.borrow().box_of(seat.owner) {
                self.seats.hosts.borrow_mut().push(host);
            }
            let mut flows = self.store.nested.take();
            let state = flows.entry(seat.owner).or_default();
            let flow = self.settle(key, state, inherited, true, seat.records);
            self.store.nested.set(flows);
            return Some(flow);
        }
        let target = match self.root {
            Root::Body { body, .. } => inherited.self_node == body,
            // Стиль начального содержащего блока есть только у корня.
            Root::TopLevel => inherited.reset_context.icb,
            Root::Viewport { flow } => (nodes.as_ptr() as usize, nodes.len()) == flow,
        };
        if !target || self.claimed.replace(true) {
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
        let owner = match self.root {
            Root::Body { body, .. } => body,
            Root::TopLevel | Root::Viewport { .. } => 0,
        };
        let key = Rc::new(FlowKey {
            owner,
            html,
            body,
            ..self.key_parts(opts)
        });
        let edges = match self.root {
            Root::Body { .. } => edges_free(key.html.as_ref()) && edges_free(key.body.as_ref()),
            Root::TopLevel | Root::Viewport { .. } => false,
        };
        let store = &self.store;
        let mut state = FlowState {
            last: store.last.take(),
            prev: store.prev.take(),
            settled: store.settled.get(),
            warm: store.warm.get(),
        };
        let flow = self.settle(key, &mut state, inherited, edges, true);
        store.last.replace(state.last);
        store.prev.replace(state.prev);
        store.settled.set(state.settled);
        store.warm.set(state.warm);
        Some(flow)
    }

    /// What every flow key of this build takes from the build's options.
    fn key_parts(&self, opts: &RenderOpts) -> FlowKey {
        FlowKey {
            owner: 0,
            outer: None,
            root: opts.root_style(),
            html: None,
            body: None,
            constraints: opts.cx.constraints.clone(),
            viewport: opts.viewport,
            text: opts.text.clone(),
            normal_line_height: opts.normal_line_height,
            fonts: opts.cx.doc().values.font_generation(),
        }
    }

    /// The flow of `key` against its last build (`state`): what of its
    /// records holds, and the flow's verdicts for this build.
    fn settle(
        self: &Rc<Self>,
        key: Rc<FlowKey>,
        state: &mut FlowState,
        inherited: &BoxStyle,
        edges: bool,
        records: bool,
    ) -> FlowCx {
        // Первая сборка потока ничего не пишет: её кадр и так самый дорогой
        // (каскад, шейпинг), а устоявшийся поток видно только со второй сборки
        // с тем же ключом.
        let last = if self.again {
            state.prev.clone()
        } else {
            let last = state.last.replace(key.clone());
            state.prev = last.clone();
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
            state.warm
        } else {
            if resized {
                // Записи, чья раскладка от ширины не зависит, годны и при новой.
                self.store.keep_width_independent(&key);
            } else if !settled {
                // Записи другого ключа не подойдут, а держат стили кадра записи.
                self.store.reset_flow(key.owner, key.outer.is_none());
            }
            if !keep_replays {
                self.reset_flow_replays(key.owner, key.outer.is_none());
            }
            let warm = std::mem::replace(&mut state.settled, settled) && settled;
            state.warm = warm;
            warm
        };
        // Any flow of the build changing its width counts (`narrow`).
        self.resized.set(self.resized.get() || resized);
        FlowCx {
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
            records,
        }
    }
}
