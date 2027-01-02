//! Ключ корневого потока и счётчики сборки, которые продвигает его ребёнок.

use crate::dom::{Children, Element};
use crate::layout::cx::{BoxConstraints, LayoutCx};
use crate::style::computed::BoxStyle;
use crate::values::readiness::LayoutGeneration;

impl super::Store {
    /// This is the shared dependency of every record in the store, including
    /// those kept without a flow key after a restyle. Local read sets can
    /// reject more hits but cannot prove independence of this generation:
    /// e.g. a CSS image can supply glyph colors before the image log starts.
    /// Stamp before the first lookup. Requests discovered later in this build
    /// must never promote untouched records to a newer generation.
    pub fn begin_layout(&self, generation: LayoutGeneration) -> bool {
        let Some(old) = self.generation.replace(Some(generation)) else {
            return true;
        };
        if old == generation {
            return true;
        }
        self.start_over();
        self.contents.take();
        false
    }
}

/// Счётчики сборки, которые поддерево продвигает: ключи краски и якорей.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Counters {
    keys: u64,
    anchors: u32,
}

impl Counters {
    pub fn read(cx: &LayoutCx) -> Self {
        Self {
            keys: cx.deferred.keys.get(),
            anchors: crate::layout::positioned::anchor::seq(&cx.layout().anchors),
        }
    }

    /// These counters advanced as far as `from` advanced to `to`: an inert
    /// subtree takes its keys in order and none of them reaches its output
    /// (`content`), so a replay after an inserted or removed box moves them.
    pub(super) fn advanced(self, from: Self, to: Self) -> Self {
        Self {
            keys: self.keys.wrapping_add(to.keys.wrapping_sub(from.keys)),
            anchors: self
                .anchors
                .wrapping_add(to.anchors.wrapping_sub(from.anchors)),
        }
    }

    pub fn write(self, cx: &LayoutCx) {
        cx.deferred.keys.set(self.keys);
        crate::layout::positioned::anchor::set_seq(&cx.layout().anchors, self.anchors);
    }
}

/// Коробка элемента без детей: ключ сравнивает только её (`dom::same_box`),
/// а дети удержали бы дерево кадра записи.
pub(super) fn box_only(e: &Element) -> Element {
    Element {
        children: Children::default(),
        ..e.clone()
    }
}

/// Окружение корневого потока, от которого зависит раскладка его детей.
pub(crate) struct FlowKey {
    /// Стиль начального содержащего блока: в него сложены снятые обёртки.
    pub(super) root: BoxStyle,
    /// Коробки `html` и `body`, если они не сняты.
    pub(super) html: Option<Element>,
    pub(super) body: Option<Element>,
    pub(super) constraints: BoxConstraints,
    pub(super) viewport: (f32, f32),
    pub(super) text: gpui::TextStyle,
    pub(super) normal_line_height: f32,
    pub(super) generation: LayoutGeneration,
}

/// The `html`/`body` boxes give the flow the same layout inputs. Their
/// paint-only values (`dom::same_layout_box`) do not reach a child's layout:
/// an inherited one (`color`) is in the child's own style, which its record
/// compares, and the others paint only these boxes, which every build builds.
fn same_boxes(a: &Option<Element>, b: &Option<Element>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => crate::dom::same_layout_box(a, b),
        _ => false,
    }
}

impl FlowKey {
    pub(super) fn same(&self, other: &Self) -> bool {
        self.same_outside_widths(other) && self.same_widths(other)
    }

    /// Everything but the widths of the flow: the containing-block and
    /// available widths of its children and the viewport width.
    pub(super) fn same_outside_widths(&self, other: &Self) -> bool {
        let (a, b) = (&self.constraints, &other.constraints);
        // The root style folds the unwrapped `html`/`body` (see `same_boxes`).
        self.root.same_layout(&other.root)
            && (self.stripped(other)
                || same_boxes(&self.html, &other.html) && same_boxes(&self.body, &other.body))
            && a.avail_h == b.avail_h
            && a.cell_bfc == b.cell_bfc
            && self.viewport.1 == other.viewport.1
            && self.text == other.text
            && self.normal_line_height == other.normal_line_height
            && self.generation == other.generation
    }

    /// The `html`/`body` boxes of this key were compared with those of the
    /// next document at a rebuild (`Store::rebase`) and dropped, so the
    /// previous document's root styles do not live beside the new ones.
    /// Computed boxes are a function of the cascaded values, compared then,
    /// and of the document inputs this key still compares (viewport, fonts).
    pub(super) fn strip_boxes(&mut self) {
        self.html = None;
        self.body = None;
    }

    /// This key's boxes went at a rebuild (`strip_boxes`): a key of a flow
    /// below `body` always has its box.
    pub(super) fn stripped(&self, other: &Self) -> bool {
        self.body.is_none() && other.body.is_some()
    }

    /// The root style and boxes are equal in their paint-only values too.
    /// A stripped key (`stripped`) answers for its root style only: the
    /// rebuild that dropped its boxes knows how they compared.
    pub(super) fn same_paint(&self, other: &Self) -> bool {
        let boxes = |a: &Option<Element>, b: &Option<Element>| match (a, b) {
            (None, None) => true,
            (Some(a), Some(b)) => crate::dom::same_box(a, b),
            _ => false,
        };
        *self.root == *other.root
            && (self.stripped(other)
                || boxes(&self.html, &other.html) && boxes(&self.body, &other.body))
    }
    /// The widths of the flow (see `same_outside_widths`).
    pub(super) fn same_widths(&self, other: &Self) -> bool {
        self.constraints.key_widths() == other.constraints.key_widths()
            && self.viewport.0 == other.viewport.0
    }

    /// Тот же поток, кроме инлайн-размера окна и содержащего блока, оба
    /// по-прежнему известны: так меняется ключ при смене ширины окна (Blink
    /// `ConstraintSpace` с другим `AvailableSize().inline_size`). Ребёнку
    /// такого потока подходит запись, только если его раскладка от этой
    /// ширины не зависит (`Width`).
    pub(super) fn same_except_width(&self, other: &Self) -> bool {
        let (a, b) = (
            self.constraints.key_widths(),
            other.constraints.key_widths(),
        );
        self.same_outside_widths(other)
            && a.0.is_some() == b.0.is_some()
            && a.1.is_some() == b.1.is_some()
    }

    /// Ширина потока: доступная ширина его блоков `width: auto`.
    pub(super) fn flow_width(&self) -> Option<f32> {
        self.constraints.key_widths().1
    }
}

#[test]
fn image_changes_reset_unproven_records_once_per_observed_generation() {
    use crate::resources::images::{
        fixtures::data_url, store::ImageRequest, tests_support::png_sized,
    };
    for batch in [1, 100] {
        let store = super::Store::default();
        let doc = crate::values::DocumentValues::detached(Default::default());
        let jobs = {
            let mut images = doc.images.borrow_mut();
            for red in 0..100 {
                let raw = data_url("image/png", &png_sized(4, 4, [red, 0, 0, 255]));
                let (url, _) = images.resolve(&raw);
                images.request(ImageRequest {
                    url,
                    options: Default::default(),
                });
            }
            images.take_jobs()
        };
        assert_eq!(jobs.len(), 100);
        assert!(store.begin_layout(doc.layout_generation()));
        for group in jobs.chunks(batch) {
            store.settled.set(true);
            {
                let mut images = doc.images.borrow_mut();
                for job in group {
                    let done = job.run(images.services());
                    assert!(done.result.is_ok());
                    assert!(images.apply_completed(done).is_some());
                }
            }
            let inputs = doc.layout_generation();
            assert!(!store.begin_layout(inputs));
            assert!(!store.settled.get());
            store.settled.set(true);
            assert!(store.begin_layout(inputs));
            assert!(store.settled.get());
        }
        doc.font_registry_changed();
        assert!(!store.begin_layout(doc.layout_generation()));
        assert!(!store.settled.get());
    }
}
