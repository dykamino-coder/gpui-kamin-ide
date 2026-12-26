//! A paint-only change of an inline element's text decoration in the kept
//! paragraphs (`text::paragraph::decor::host`): the paragraph that holds the
//! element's text takes the new decorated runs between frames, and its
//! decoration runs in the scene layer are recorded again before the next
//! frame replays, instead of a build.

use super::super::Store;
use crate::style::computed::ResetTextBox;
use crate::text::paragraph::KeptSlot;
use std::ops::Range;
use std::rc::Rc;

use super::node_index::SEVERAL;

/// What a paint-only change of an element's text decoration did to the kept
/// paragraphs (`Store::restyle_decorations`).
pub enum DecorRestyle {
    /// No kept paragraph holds the element's text.
    Unkept,
    /// The paragraph that holds it cannot take the change (or more than one
    /// does): it is as it was, and the frame is built.
    Refused(&'static str),
    /// The paragraph took it; its decoration runs paint again.
    Taken(DecorRepaint),
}

/// The decoration runs of a kept paragraph that paint again
/// (`Store::queue_decor_repaints`): those on the lines of `range`.
pub struct DecorRepaint {
    slot: Rc<KeptSlot>,
    owner: u32,
    range: Range<usize>,
}

impl DecorRepaint {
    /// The element that owns the paragraph's decoration runs.
    pub fn owner(&self) -> u32 {
        self.owner
    }

    /// Record the paragraph's decoration runs on its changed lines again
    /// into `layer` (`gpui::Window::rerecord_layer_host_runs`). `None`, as
    /// for a box, when the layer holds no run of this paragraph's last paint
    /// to record: the frame is built.
    pub fn paint(
        &self,
        layer: &gpui::LayerHandle,
        window: &mut gpui::Window,
        cx: &mut gpui::App,
    ) -> Result<bool, &'static str> {
        let para = self.slot.take().ok_or("its kept paragraph is in use")?;
        let keys = layer.host_keys(self.owner);
        let painted = if keys.is_empty() {
            Err("the layer holds no decoration run of the paragraph")
        } else if !para.decor_runs_complete(&keys) {
            Err("the layer holds an incomplete set of the paragraph's painted lines")
        } else {
            let range = &self.range;
            let touches = |key: &gpui::HostRun| para.decor_run_touches(key, range);
            window
                .rerecord_layer_host_runs(layer, self.owner, cx, touches, |w, cx, _, key| {
                    para.repaint_decor(key, w, cx)
                })
                .ok_or("the layer refused the new decoration runs")
        };
        self.slot.put(para);
        painted
    }
}

impl super::Records {
    /// `text` as the base style of a kept paragraph's decorations: the value
    /// the last one took when equal, so the paragraphs of a document hold
    /// one copy (`DecorSource::base`).
    pub(super) fn decor_base(&self, text: &gpui::TextStyle) -> Rc<gpui::TextStyle> {
        let last = self.decor_base.take();
        let base = match last {
            Some(last) if *last == *text => last,
            _ => Rc::new(text.clone()),
        };
        self.decor_base.set(Some(base.clone()));
        base
    }
}

impl Store {
    /// The text-decoration values of element `node` became those of `text`,
    /// a paint-only change (`Computed::with_paint_of`): the kept paragraph
    /// that holds the element's text takes the new decorated runs
    /// (`Paragraph::restyle_decorations`).
    pub fn restyle_decorations(
        &self,
        node: u64,
        inner: &[u64],
        text: &ResetTextBox,
        vcx: crate::values::ValueCx<'_>,
    ) -> DecorRestyle {
        let records = &self.paragraphs;
        // The element's own text and that of its inline descendants lie in
        // one paragraph.
        let (id, apart) = {
            let index = records.by_node.take();
            let id = index.get(&node).copied();
            let apart = inner
                .iter()
                .filter_map(|n| index.get(n))
                .any(|other| Some(*other) != id);
            records.by_node.set(index);
            (id, apart)
        };
        let Some(id) = id else {
            return DecorRestyle::Unkept;
        };
        if apart {
            return DecorRestyle::Refused("its descendants' text is in another kept paragraph");
        }
        let record = records.with(|map| map.get(&id).cloned());
        let Some(record) = record.filter(|_| id != SEVERAL) else {
            return DecorRestyle::Refused("its text is in several kept paragraphs");
        };
        let Some(mut para) = record.slot.take() else {
            return DecorRestyle::Refused("its kept paragraph is in use");
        };
        let range = para.restyle_decorations(node, inner, text, vcx);
        let owner = para.decor_owner();
        record.slot.put(para);
        match range {
            Ok(range) if owner != 0 => DecorRestyle::Taken(DecorRepaint {
                slot: record.slot.clone(),
                owner,
                range,
            }),
            Ok(_) => DecorRestyle::Refused("the paragraph has no owner element"),
            Err(why) => DecorRestyle::Refused(why),
        }
    }

    /// Queue decoration runs to record again before the next frame replays
    /// (`document::retained`).
    pub fn queue_decor_repaints(&self, repaints: Vec<DecorRepaint>) {
        let mut queued = self.decor_repaints.take();
        queued.extend(repaints);
        self.decor_repaints.replace(queued);
    }

    /// Take the queued decoration runs.
    pub fn take_decor_repaints(&self) -> Vec<DecorRepaint> {
        self.decor_repaints.take()
    }
}
