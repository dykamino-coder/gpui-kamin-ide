//! KaminIDE patch: buffers owned by the variable-sized primitive read answers.

use super::record::Read;
use crate::heap_report::{HeapSink, vec};
use std::any::Any;

pub(super) fn answer(read: Read, value: &dyn Any, sink: &mut HeapSink) {
    let path = "layout/solved/answer-buffers";
    match read {
        Read::GridTracks | Read::ParentGridTracks => {
            type Tracks = Option<(Vec<(f32, f32)>, Vec<(f32, f32)>)>;
            if let Some(Some((columns, rows))) = value.downcast_ref::<Tracks>() {
                vec(sink, path, columns);
                vec(sink, path, rows);
            }
        }
        Read::ParentFlexLayout => {
            type Flex = Option<(crate::FlexLayout, Vec<u64>)>;
            if let Some(Some((layout, identities))) = value.downcast_ref::<Flex>() {
                vec(sink, path, identities);
                vec(sink, path, &layout.lines);
                for line in &layout.lines { vec(sink, path, &line.items); }
            }
        }
        _ => {}
    }
}
