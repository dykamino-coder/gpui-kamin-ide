//! KaminIDE patch: detached text outputs and the heap retained by their geometry.

use super::*;

impl crate::LeafOutputs for TextLayout {
    fn outputs(&self) -> Option<Rc<dyn std::any::Any>> {
        Some(Rc::new(self.0.borrow().clone()?))
    }

    fn inherit(&self, outputs: &Rc<dyn std::any::Any>) {
        if let Some(inner) = outputs.downcast_ref::<TextLayoutInner>() {
            *self.0.borrow_mut() = Some(inner.clone());
        }
    }

    fn heap_reporter(&self) -> crate::OutputHeapReporter {
        |outputs, sink| {
            let Some(inner) = outputs.downcast_ref::<TextLayoutInner>() else { return };
            let path = "layout/solved/text-lines";
            if inner.lines.spilled() {
                sink(path, inner.lines.as_ptr().cast(), inner.lines.capacity() * size_of::<WrappedLine>());
            }
            for line in &inner.lines {
                line.heap_report(sink);
            }
        }
    }
}
