//! Buffers retained by a detached formatting-context geometry snapshot.

use super::FlowGeometry;
use kamin_heap::{HeapSize, Ops};

fn buffer<T>(items: &Vec<T>, ops: &mut Ops) -> usize {
    ops.buffer(items.as_ptr(), items.capacity())
}

impl HeapSize for FlowGeometry {
    fn heap_size(&self, ops: &mut Ops) -> usize {
        let mut bytes = buffer(&self.line_pushes, ops)
            + buffer(&self.float_leads, ops)
            + ops.table::<(u64, (f32, f32))>(self.boxes.capacity())
            + buffer(&self.float_contexts, ops)
            + buffer(&self.inline, ops)
            + buffer(&self.cuts, ops)
            + buffer(&self.solid, ops)
            + buffer(&self.line_boxes, ops)
            + buffer(&self.floats, ops);
        for push in self
            .line_pushes
            .iter()
            .chain(self.float_leads.iter().map(|(_, push)| push))
        {
            bytes += ops.shallow(std::rc::Rc::as_ptr(&push.growth));
            bytes += buffer(&push.growth.borrow(), ops);
        }
        for float in &self.float_contexts {
            bytes += buffer(&float.scope, ops);
        }
        for paragraph in &self.inline {
            bytes += buffer(&paragraph.scope, ops) + buffer(&paragraph.lines, ops);
        }
        bytes
    }
}
