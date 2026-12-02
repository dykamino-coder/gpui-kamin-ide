//! The rebuild ledger of a `:hover` change: every record names the hover as
//! its source, a style group as its reason and the element it reached; and
//! how a session recording names the element under the pointer.

use super::states::source;
use crate::document::Document;
use kamin_style::journal::{Work, take_rebuilds};

// The hover changes a layout value: a new text decoration alone is paint
// (`revision::layer_write::decor`).
const LINK: &str = "<!doctype html><style>a{color:#00f;text-decoration:none}\
    a:hover{color:#f00;padding-left:1px}</style>\
    <body><p>before <a id=l href=#x>link</a> after</p><p>other</p></body>";

#[test]
fn a_hover_records_what_it_rebuilt_and_why() {
    let mut doc = Document::builder(LINK, "").build().unwrap();
    let (_one, _reader) = crate::why::test_reader();
    take_rebuilds();
    let link = source(&doc.source_dom(), "l").unwrap();
    for target in [Some(&link), None] {
        doc.set_hovered(target).unwrap();
        let r = take_rebuilds();
        let what = format!("hovered {}: {r:#?}", target.is_some());
        assert!(!r.entries.is_empty(), "{what}");
        assert!(
            r.entries.iter().all(|e| e.source == "state:hover"),
            "{what}"
        );
        assert!(r.entries.iter().all(|e| !e.reason.is_empty()), "{what}");
        assert!(r.counts.nodes.iter().sum::<u64>() >= 1, "{what}");
        let ((_, source, _), nodes) = r.counts.top().expect("a main reason");
        assert_eq!(source, "state:hover", "{what}");
        assert!(nodes >= 1, "{what}");
        // The style column counts the elements whose style was computed again.
        assert!(r.counts.nodes[Work::Style as usize] >= 1, "{what}");
        // Laid out and rebuilt boxes name the style group that sent them.
        let layout = r.entries.iter().find(|e| e.work == Work::Layout);
        let layout = layout.unwrap_or_else(|| panic!("a layout restyle: {what}"));
        let rebox = r.entries.iter().find(|e| e.work == Work::Build);
        let rebox = rebox.unwrap_or_else(|| panic!("a rebuilt unit: {what}"));
        assert_eq!(rebox.reason, layout.reason, "{what}");
        assert!(rebox.detail.contains(layout.reason), "{what}");
        // The cause is a group of work, not the style probe.
        let ((work, _, reason), _) = r.counts.cause().expect("a cause");
        assert!(work != Work::Style || reason != "restyle", "{what}");
    }
    // A state no rule reads changes no value: its probe is the only work.
    doc.set_active(Some(&link)).unwrap();
    let r = take_rebuilds();
    assert_eq!(r.counts.records, [r.counts.records[0], 0, 0, 0], "{r:#?}");
}

#[test]
fn a_pointed_element_is_named_for_a_session_recording() {
    let doc = Document::builder(LINK, "").build().unwrap();
    // Key 0: over the document but no box, which is its document element.
    let root = doc.pointed(0).expect("the document element");
    assert_eq!(root.tag, "html");
    assert_eq!(root.text, "before link after other");
    let key = source(&doc.source_dom(), "l").unwrap().key().packed();
    let link = doc.pointed(key).expect("the link");
    assert_eq!(
        (link.tag.as_str(), link.id.as_str(), link.text.as_str()),
        ("a", "l", "link")
    );
}
