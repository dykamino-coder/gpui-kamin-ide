//! Kept paragraph records in the memory report by owner (`heap-report`,
//! docs/memprof.md): the record table, the records and their node lists
//! (`layout/paragraph-records`), the index of their inline elements
//! (`layout/paragraph-node-index`) and the decoration source of each kept
//! paragraph under its own `text/decor-*` paths.

use super::{ParaRecord, Records};
use std::rc::Rc;

impl super::super::Store {
    /// Kept paragraphs and their decoration sources in the memory report.
    pub fn paragraph_heap_report(&self, ops: &mut kamin_heap::Ops) {
        self.paragraphs.heap_report(ops);
    }
}

impl Records {
    /// The heap blocks of the kept paragraph records.
    fn heap_report(&self, ops: &mut kamin_heap::Ops) {
        let map = self.map.take();
        let index = self.by_node.take();
        ops.at("layout/paragraph-records", |ops| {
            let mut total = ops.table::<(u64, Rc<ParaRecord>)>(map.capacity());
            for record in map.values() {
                total += ops.shallow(Rc::as_ptr(record));
                total += ops.buffer(record.nodes.as_ptr(), record.nodes.len());
            }
            total
        });
        ops.at("layout/paragraph-node-index", |ops| index.heap_size(ops));
        for record in map.values() {
            record.slot.decor_heap(ops);
        }
        self.by_node.set(index);
        self.map.set(map);
    }
}
