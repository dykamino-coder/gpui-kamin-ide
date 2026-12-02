//! The document's shape for a fragment tree owned by the document: the live
//! boxes, the boxes already holding a layout result (`LayoutSlot`), and the
//! sizes of the records such a tree adds to, as this build lays them out
//! (`size_of`, not an estimate).

use kamin_layout::document::boxes::BoxRecord;
use kamin_layout::layout::retained::{InlineFragments, LayoutSlot};
use serde_json::{Value, json};
use std::mem::size_of;

pub fn to_json(doc: &crate::Document) -> Value {
    let [boxes, slots, inline] = doc.box_census();
    json!({
        "boxes": boxes, "layout_slots": slots, "inline_slots": inline,
        "size_box_record": size_of::<BoxRecord>(),
        "size_layout_slot": size_of::<LayoutSlot>(),
        "size_inline_fragments": size_of::<InlineFragments>(),
        "size_gpui_style": size_of::<gpui::Style>(),
        "size_bounds": size_of::<gpui::Bounds<gpui::Pixels>>(),
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_shape_counts_the_boxes_of_a_document() {
        let doc = crate::Document::builder("<p>a</p><p>b</p>", "")
            .build()
            .unwrap();
        let shape = super::to_json(&doc);
        assert!(shape["boxes"].as_u64().unwrap() >= 2);
        assert!(shape["size_box_record"].as_u64().unwrap() > 0);
    }
}
