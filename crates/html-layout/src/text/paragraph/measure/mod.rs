//! Измерения абзацев, принадлежащие документу, и результаты text-fit от измерения к отрисовке.

mod bidi_levels;
mod cache_keys;
mod chunked;
mod chunks;
mod flow_cut;
mod frame_cache;
mod geometry_key;
mod min_content;
mod padding;
mod width;
#[cfg(test)]
mod width_tests;

use crate::text::paragraph::{Line, Seg};
use frame_cache::FrameCache;
use std::{cell::RefCell, rc::Rc};

/// Paragraphs and their layout probes share only their document's measurements.
#[derive(Default)]
pub struct MeasureCache {
    pub(in crate::text::paragraph) splits: RefCell<FrameCache<Rc<Vec<Line>>>>,
    pub(in crate::text::paragraph) fitted: RefCell<FrameCache<f32>>,
    pub(in crate::text::paragraph) measured: RefCell<FrameCache<Vec<Seg>>>,
    /// Line splits computed because the cache had no entry (observation for tests).
    #[cfg(any(test, feature = "engine-test-support"))]
    pub split_misses: std::cell::Cell<usize>,
}

impl MeasureCache {
    pub(crate) fn begin_frame(&self) {
        self.splits.borrow_mut().begin_frame();
        self.measured.borrow_mut().begin_frame();
        self.fitted.borrow_mut().begin_frame();
    }

    pub(super) fn remember_fit(&self, key: u64, k: f32) {
        self.fitted.borrow_mut().insert(key, k);
    }
}

#[cfg(feature = "heap-report")]
impl MeasureCache {
    /// Замеры абзацев документа для отчёта памяти по владельцам: разрезы на
    /// строки, позиции и раскладки кусков выключки. Раскладку, общую с кэшем
    /// строк GPUI, считает тот, кто обошёл её первым.
    pub fn heap_size(&self, ops: &mut kamin_heap::Ops) -> usize {
        let splits = self.splits.try_borrow().map_or(0, |cache| {
            cache.heap_size(ops, |lines, ops| match ops.shallow(Rc::as_ptr(lines)) {
                0 => 0,
                own => own + ops.buffer(lines.as_ptr(), lines.capacity()),
            })
        });
        let fitted = self
            .fitted
            .try_borrow()
            .map_or(0, |cache| cache.heap_size(ops, |_, _| 0));
        let measured = self.measured.try_borrow().map_or(0, |cache| {
            cache.heap_size(ops, |segs, ops| {
                let mut total = ops.buffer(segs.as_ptr(), segs.capacity());
                for seg in segs {
                    let layout = ops.shallow(std::sync::Arc::as_ptr(&seg.layout));
                    if layout > 0 {
                        let runs = &seg.layout.runs;
                        total += layout + ops.buffer(runs.as_ptr(), runs.capacity());
                        for run in runs {
                            total += ops.buffer(run.glyphs.as_ptr(), run.glyphs.capacity());
                        }
                    }
                    let own = ops.shallow(Rc::as_ptr(&seg.positions));
                    if own > 0 {
                        total += own
                            + seg
                                .positions
                                .get()
                                .map_or(0, |list| ops.buffer(list.as_ptr(), list.capacity()));
                    }
                }
                total
            })
        });
        splits + fitted + measured
    }
}

impl crate::text::paragraph::Paragraph {
    /// Запомнить части замера `key` (абзац без частей — ничего): список
    /// хранится в памяти строк текстовой системы рядом с самими частями.
    fn remember_chunks(&self, key: u64, chunks: &chunked::Keys, window: &gpui::Window) {
        if chunks.len > 0 {
            window
                .text_system()
                .put_line_piece_list(list_key(key), &chunks.keys[..chunks.len]);
        }
    }

    /// Части держатся в памяти, пока держится замер их абзаца.
    fn keep_chunks(&self, key: u64, window: &gpui::Window) {
        if self.text.len() >= chunks::LONG {
            window.text_system().keep_line_pieces(list_key(key));
        }
    }
}

/// Ключ списка частей замера `key`: не совпадает с ключами самих частей.
fn list_key(key: u64) -> u64 {
    key.rotate_left(29) ^ 0x9E37_79B9_7F4A_7C15
}

#[cfg(test)]
mod tests {
    #[test]
    fn document_and_render_advance_measurements_once_per_frame() {
        let doc = crate::Document::builder("<p>text</p>", "").build().unwrap();
        let opts = crate::RenderOpts {
            text: Default::default(),
            viewport: (800., 600.),
            normal_line_height: 1.31,
            cx: Default::default(),
            frag: Default::default(),
        };
        let first = doc.frame_opts(&opts);
        let cache = first.cx.paragraph().paragraphs.clone();
        crate::interactive::frame::frame_sanitize(&first.cx);
        cache.fitted.borrow_mut().insert(1, 16.);
        for _ in 0..3 {
            let next = doc.frame_opts(&opts);
            crate::interactive::frame::frame_sanitize(&next.cx);
            // Повторный render в одном кадре документа не меняет поколение.
            crate::interactive::frame::frame_sanitize(&next.cx);
            assert_eq!(cache.fitted.borrow_mut().get(&1), Some(&16.));
        }
        doc.frame_opts(&opts);
        doc.frame_opts(&opts);
        assert!(cache.fitted.borrow_mut().get(&1).is_none());
    }

    #[test]
    fn low_level_render_without_document_still_ages_its_measurements() {
        let cx = crate::layout::cx::LayoutCx::default();
        let cache = &cx.paragraph().paragraphs;
        cache.fitted.borrow_mut().insert(1, 16.);
        crate::interactive::frame::frame_sanitize(&cx);
        assert_eq!(cache.fitted.borrow_mut().get(&1), Some(&16.));
        crate::interactive::frame::frame_sanitize(&cx);
        crate::interactive::frame::frame_sanitize(&cx);
        assert!(cache.fitted.borrow_mut().get(&1).is_none());
    }
}
