//! Claiming a flow for a build: its key, its state between builds and the
//! records a key change drops (`FlowCx`).

use super::super::plain::edges_free;
use super::super::{FlowKey, FlowReuse, Root};
use super::FlowCx;
use crate::layout::options::RenderOpts;
use crate::style::computed::BoxStyle;
use std::rc::Rc;

impl FlowReuse {
    /// Занять поток контейнера `inherited`, если это корневой поток этого
    /// документа (`body` или начальный содержащий блок снятых обёрток) в
    /// обычной сборке: без фрагментации, обрезки строк, руби и отложенных
    /// внепоточных сборок. Ключ, отличный от прошлой сборки, сбрасывает записи.
    pub(crate) fn claim(
        self: &Rc<Self>,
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
        };
        if !plain {
            return None;
        }
        let nested = !target;
        let state = match nested {
            true => self.nested_state(inherited, opts)?,
            false if self.claimed.replace(true) => return None,
            false => self.store.root.clone(),
        };
        let (html, body) = match self.root {
            _ if nested => (None, None),
            Root::Body { html, .. } => (
                match html {
                    Some(_) => Some(self.seen.0.get()?.clone()),
                    None => None,
                },
                Some(self.seen.1.get()?.clone()),
            ),
            Root::TopLevel => (None, None),
        };
        let key = FlowKey {
            root: opts.root_style(),
            html,
            body,
            flow: if nested { inherited.self_node } else { 0 },
            container: nested.then(|| inherited.clone()),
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
            state.prev.borrow().clone()
        } else {
            let last = state.last.replace(Some(key.clone()));
            state.prev.replace(last.clone());
            last
        };
        let had_last = last.is_some();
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
            state.warm.get()
        } else {
            if resized {
                // Записи, чья раскладка от ширины не зависит, годны и при новой.
                self.store.keep_width_independent(&key);
            } else if !settled && nested {
                // A nested flow's records are its own; a new one has none.
                self.store.reset_flow(key.flow);
            } else if !settled {
                // Записи другого ключа не подойдут, а держат стили кадра записи.
                self.store.reset();
            }
            // A new nested flow drops no replay: none was made under its key.
            if !keep_replays && (had_last || !nested) {
                self.store.reset_replays();
            }
            let warm = state.settled.replace(settled) && settled;
            state.warm.set(warm);
            warm
        };
        // The width changes for every flow below one whose width changes.
        self.resized.set(self.resized.get() || resized);
        let edges = match self.root {
            // A nested flow builds its first and last children: the block
            // reads their margins and baselines.
            _ if nested => false,
            Root::Body { .. } => edges_free(key.html.as_ref()) && edges_free(key.body.as_ref()),
            Root::TopLevel => false,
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
            nested,
        })
    }
}
