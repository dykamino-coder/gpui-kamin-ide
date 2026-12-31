//! One queue for a stacking context, whatever paints the box and whenever it
//! is built (CSS 2.1 Appendix E steps 8 and 9): the key and the owner of a box
//! come from the tree.

use super::stack_levels::{FLOW, ONE, OUTER, TWO, order};

const CONTEXT: &str = "position:relative;z-index:0";

#[test]
fn a_resizable_box_and_an_atom_of_a_line_have_their_levels() {
    for two in [
        "<div class=two style='position:relative;z-index:2;margin-top:-20px;\
         resize:both;overflow:hidden'></div>",
        "<span class=two style='display:inline-block;position:relative;z-index:2;\
         top:-20px'></span>",
    ] {
        let found = order(&format!(
            "<div style='{CONTEXT}'>\
             <div class=one style='position:relative;z-index:1'></div>{two}</div>"
        ));
        assert_eq!(found, [ONE, TWO], "{two}");
        let lower = order(&format!(
            "<div style='{CONTEXT}'>{}<div class=one style='position:relative;z-index:1'></div></div>",
            two.replace("z-index:2", "z-index:0")
        ));
        assert_eq!(lower, [TWO, ONE], "{two}");
    }
}

#[test]
fn a_contained_context_has_one_queue() {
    let found = order(&format!(
        "<div style='{CONTEXT};contain:paint'>\
         <div class=two style='position:relative;z-index:2'></div>\
         <div><div class=one style='position:absolute;left:0;top:0;z-index:1'></div></div></div>"
    ));
    assert_eq!(found, [ONE, TWO]);
}

/// The containing block of the box lies outside the context that owns it.
#[test]
fn a_box_laid_out_outside_its_context_is_painted_in_it() {
    for (own, outer) in [
        ("isolation:isolate", CONTEXT),
        ("opacity:.99", CONTEXT),
        ("isolation:isolate", ""),
    ] {
        let found = order(&format!(
            "<div style='{outer}'><div style='{own}'>\
             <div class=two style='position:absolute;top:0;left:0;z-index:9'></div></div>\
             <div class=one style='position:relative;z-index:0'></div></div>"
        ));
        assert_eq!(found, [TWO, ONE], "{own} in {outer:?}");
    }
}

#[test]
fn content_built_during_layout_keeps_its_place_in_the_tree() {
    let found = order(&format!(
        "<div style='{CONTEXT}'><div style='overflow:scroll;height:60px'>\
         <div class=two style='position:relative;z-index:1'></div></div>\
         <div class=one style='position:relative;z-index:1;margin-top:-60px'></div></div>"
    ));
    assert_eq!(found, [TWO, ONE]);
}

#[test]
fn a_relative_block_beside_a_float_has_its_level() {
    let found = order(
        "<div style='width:200px;height:200px'>\
         <div style='float:right;width:1px;height:50px'></div>\
         <div class=two style='position:relative;z-index:2'></div>\
         <div class=one style='position:relative;z-index:1;top:-20px'></div></div>",
    );
    assert_eq!(found, [ONE, TWO]);
}

/// Levels of the root context are compared with each other too, `fixed` and
/// `sticky` boxes included.
#[test]
fn the_root_context_has_the_same_queue() {
    for two in [
        "position:fixed;top:0;left:0",
        "position:sticky;top:0",
        "position:absolute;top:0;left:0",
        "position:relative",
        "position:relative;overflow:auto",
    ] {
        let above = order(&format!(
            "<div class=two style='{two};z-index:2'></div>\
             <div class=one style='position:relative;z-index:1'></div><div class=flow></div>"
        ));
        assert_eq!(above, [FLOW, ONE, TWO], "{two}");
        let equal = order(&format!(
            "<div class=two style='{two}'></div>\
             <div class=one style='position:relative'></div><div class=flow></div>"
        ));
        assert_eq!(equal, [FLOW, TWO, ONE], "{two}");
    }
}

#[test]
fn a_table_part_has_its_level() {
    for part in ["cell", "row", "group"] {
        let own = |name| {
            if name == part {
                "position:relative"
            } else {
                ""
            }
        };
        let found = order(&format!(
            "<div class=one style='position:absolute;top:0;left:0'></div>\
             <table cellspacing=0 cellpadding=0><tbody style='{}'><tr style='{}'>\
             <td class=two style='{}'></td></tr></tbody></table>\
             <div class=outer style='position:absolute;top:0;left:0'></div>",
            own("group"),
            own("row"),
            own("cell")
        ));
        assert_eq!(found, [ONE, TWO, OUTER], "{part}");
    }
}

#[test]
fn a_nested_document_is_a_context() {
    let found = order(
        "<iframe style='border:0;width:100px;height:60px' srcdoc=\"\
         <body style='margin:0'><div style='width:60px;height:30px;background:#f00;\
         position:relative;z-index:9;cursor:pointer'></div>\"></iframe>\
         <div class=one style='position:relative;margin-top:-60px'></div>",
    );
    assert_eq!(found, [TWO, ONE]);
}

/// A line taller than its column is painted whole in the column it begins in;
/// an atom that leaves the line for the queue goes with it.
#[test]
fn a_queued_atom_stays_in_the_column_of_its_line() {
    let atom = |style: &str| -> Vec<_> {
        let html = format!(
            "<style>body{{margin:0;line-height:0}}</style>\
             <div style='position:relative;z-index:0;width:200px;height:40px;columns:2;\
             column-gap:20px;column-fill:auto'><div><div style='height:10px'></div>\
             <span style='display:inline-block;width:30px;height:60px;background:#f00;\
             {style}'></span></div></div>"
        );
        super::quads(&html, 300., 300.)
            .into_iter()
            .filter(|(_, color)| color.alpha(1.).to_rgb() == gpui::rgb(TWO))
            .map(|(bounds, _)| bounds)
            .collect()
    };
    let plain = atom("");
    assert_eq!(plain.len(), 1, "{plain:?}");
    for style in [
        "position:relative",
        "position:relative;z-index:1",
        "opacity:.99",
    ] {
        assert_eq!(atom(style), plain, "{style}");
    }
}

/// Step 5 paints the floats that are not positioned; the others, and those that
/// are stacking contexts, are painted at their level.
#[test]
fn a_float_with_a_level_is_painted_in_the_queue() {
    for level in ["position:relative", "opacity:.9", "clip-path:inset(0)"] {
        let found = order(&format!(
            "<div class=two style='float:left;{level}'></div>\
             <div class=one style='float:left;margin-left:-40px'></div>\
             <div class=flow></div>"
        ));
        assert_eq!(found, [FLOW, ONE, TWO], "{level}");
    }
    let raised = order(
        "<div class=two style='float:left;position:relative;z-index:2'></div>\
         <div class=one style='position:relative;z-index:1'></div>",
    );
    assert_eq!(raised, [ONE, TWO]);
    let lowered = order(
        "<div class=two style='float:left;position:relative;z-index:-1'></div>\
         <div class=flow></div>",
    );
    assert_eq!(lowered, [TWO, FLOW]);
}

#[test]
fn a_caption_is_over_the_picture_of_its_floated_card() {
    for float in ["", "float:left"] {
        let found = order(&format!(
            "<div style='position:relative;width:70px;{float}'>\
             <span class=two style='display:inline-block'></span>\
             <div class=one style='position:absolute;left:0;top:10px'></div></div>"
        ));
        assert_eq!(found, [TWO, ONE], "{float:?}");
    }
}
