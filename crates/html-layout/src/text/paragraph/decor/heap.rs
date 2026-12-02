//! The decoration source of a kept paragraph in the memory report by owner
//! (`heap-report`, docs/memprof.md): its box, its pieces, the styles they
//! keep and the line inputs of its last paint, each under its own path.

use super::host::{DecorSource, LinePaint};
use super::*;
use std::rc::Rc;

impl Paragraph {
    /// The heap blocks of this paragraph's decoration source, if it keeps one.
    pub(crate) fn decor_heap(&self, ops: &mut kamin_heap::Ops) {
        let Some(source) = self.decor_host.source.as_deref() else {
            return;
        };
        ops.at("text/decor-sources", |ops| {
            let at: *const DecorSource = source;
            // The base style is one value for the document's paragraphs.
            ops.block(at.cast(), size_of::<DecorSource>()) + ops.shallow(Rc::as_ptr(&source.base))
        });
        ops.at("text/decor-pieces", |ops| {
            ops.buffer(source.pieces.as_ptr(), source.pieces.capacity())
        });
        ops.at("text/decor-styles", |ops| {
            ops.buffer(source.styles.as_ptr(), source.styles.capacity())
        });
        ops.at("text/decor-lines", |ops| {
            let Ok(lines) = source.paint.lines.try_borrow() else {
                return 0;
            };
            let mut total = ops.buffer(lines.as_ptr(), lines.capacity());
            for line in lines.iter() {
                if let LinePaint::Flat { suffix, .. } = line {
                    total += ops.buffer(suffix.as_ptr(), suffix.capacity());
                }
            }
            total
        });
    }
}
