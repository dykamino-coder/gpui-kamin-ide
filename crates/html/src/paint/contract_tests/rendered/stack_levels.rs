//! Positive stack levels inside a stacking context below the root
//! (CSS 2.1 §9.9.1 and Appendix E steps 8 and 9).

use super::{cursors, kept_quads, quads, top};
use gpui::CursorStyle;

pub(super) const TWO: u32 = 0xff0000;
pub(super) const ONE: u32 = 0x0000ff;
pub(super) const FLOW: u32 = 0x00ff00;
pub(super) const OUTER: u32 = 0xffff00;

/// The colors named above in paint order, the same in a document drawn once and
/// in one the host keeps. The pointer meets the box painted last at a place.
pub(super) fn order(body: &str) -> Vec<u32> {
    let html = format!(
        "<style>html{{background:white}} body{{margin:0}} \
         .two,.one,.outer{{width:60px;height:30px}} \
         .two{{background:#f00;cursor:pointer}} .one{{background:#00f;cursor:crosshair}} \
         .outer{{background:#ff0;cursor:not-allowed}} \
         .flow{{height:20px;background:#0f0;cursor:help}}</style>{body}"
    );
    let name = |color: gpui::Hsla| {
        [TWO, ONE, FLOW, OUTER]
            .into_iter()
            .find(|&c| color.alpha(1.).to_rgb() == gpui::rgb(c))
    };
    let named = |found: &[(_, gpui::Hsla)]| -> Vec<u32> {
        found.iter().filter_map(|&(_, color)| name(color)).collect()
    };
    let painted = quads(&html, 300., 300.);
    let found = named(&painted);
    let kept = named(&kept_quads(&html, 300., 300.));
    assert_eq!(kept, found, "kept: {body}");
    if body.contains("z-index:-") {
        // A box of the flow over a negative level is met even where nothing of
        // it is painted; `below_flow` checks the pointer there.
        return found;
    }
    let places: Vec<(f32, f32)> = painted
        .iter()
        .filter(|&&(_, color)| name(color).is_some())
        .map(|(bounds, _)| bounds.center())
        .map(|at| (at.x.into(), at.y.into()))
        .collect();
    let met = cursors(&html, false, 300., 300., &places);
    for (&(x, y), met) in places.iter().zip(met) {
        let expected = match top(&painted, x, y).and_then(name) {
            Some(TWO) => CursorStyle::PointingHand,
            Some(ONE) => CursorStyle::Crosshair,
            Some(OUTER) => CursorStyle::OperationNotAllowed,
            _ => continue,
        };
        assert_eq!(met, expected, "pointer at {x}, {y}: {body}");
    }
    found
}

#[test]
fn levels_are_ordered_inside_every_kind_of_context() {
    for context in [
        "isolation:isolate",
        "opacity:.9",
        "transform:translate(1px,1px)",
        "will-change:transform",
        "position:relative;z-index:0",
        "position:relative;z-index:3",
        "isolation:isolate;overflow:hidden",
        "contain:paint",
        "mask-image:linear-gradient(#000,#000)",
        "clip-path:inset(0)",
        "clip-path:polygon(0 0,100% 0,100% 100%,0 100%)",
        "clip-path:border-box",
        "backdrop-filter:blur(1px)",
        "perspective:100px",
        "view-transition-name:a",
        "position:sticky;top:0",
    ] {
        let found = order(&format!(
            "<div style='{context}'>\
             <div class=two style='position:relative;z-index:2'></div>\
             <div class=one style='position:relative;z-index:1;margin-top:-20px'></div>\
             <div class=flow></div></div>"
        ));
        assert_eq!(found, [FLOW, ONE, TWO], "{context}");
    }
}

/// A float or a positioned box with `z-index: auto` paints like a context but
/// holds no levels: those of its descendants belong to the context around it.
#[test]
fn a_pseudo_context_holds_no_levels() {
    for wrap in [
        "float:left;width:70px",
        "position:relative",
        "display:flow-root",
        "overflow:hidden",
    ] {
        let found = order(&format!(
            "<div style='isolation:isolate'>\
             <div style='{wrap}'><div class=two style='position:relative;z-index:2'></div></div>\
             <div style='{wrap}'><div class=one style='position:relative;z-index:1'></div></div>\
             <div class=flow></div></div>"
        ));
        assert_eq!(found, [FLOW, ONE, TWO], "{wrap}");
        let same = order(&format!(
            "<div style='isolation:isolate'>\
             <div style='{wrap}'><div class=two style='position:relative;z-index:2'></div></div>\
             <div style='{wrap}'><div class=one style='position:relative;z-index:2'></div></div></div>"
        ));
        assert_eq!(same, [TWO, ONE], "equal levels keep the tree order: {wrap}");
    }
}

#[test]
fn boxes_out_of_the_flow_have_levels_too() {
    for (two, one) in [
        (
            "position:absolute;top:0;left:0",
            "position:absolute;top:10px;left:0",
        ),
        ("position:absolute", "position:absolute"),
        (
            "position:absolute;top:0;display:inline",
            "position:absolute;top:0;display:inline",
        ),
    ] {
        for tag in ["div", "span"] {
            let found = order(&format!(
                "<div style='isolation:isolate;position:relative'>\
                 <{tag} class=two style='{two};z-index:3'></{tag}>\
                 <{tag} class=one style='{one};z-index:2'></{tag}>\
                 <div class=flow></div></div>"
            ));
            assert_eq!(found, [FLOW, ONE, TWO], "{tag} {two}");
        }
    }
}

/// `position: fixed` under a transform is a box of that context.
#[test]
fn a_fixed_box_under_a_transform_keeps_its_level() {
    let found = order(
        "<div style='transform:translate(1px,1px)'>\
         <div class=two style='position:fixed;top:0;z-index:2'></div>\
         <div class=one style='position:relative;z-index:1'></div>\
         <div class=flow></div></div>",
    );
    assert_eq!(found, [FLOW, ONE, TWO]);
}

#[test]
fn a_scroller_has_a_level() {
    let found = order(
        "<div style='isolation:isolate'>\
         <div class=two style='position:relative;z-index:2;overflow:auto'></div>\
         <div class=one style='position:relative;z-index:1;overflow:auto'></div>\
         <div class=flow></div></div>",
    );
    assert_eq!(found, [FLOW, ONE, TWO]);
}

#[test]
fn a_level_does_not_leave_its_context() {
    let found = order(
        "<div style='position:relative;z-index:0'>\
         <div class=two style='position:relative;z-index:9'></div></div>\
         <div class=outer style='position:relative;margin-top:-20px'></div>",
    );
    assert_eq!(found, [TWO, OUTER]);
    let nested = order(
        "<div style='isolation:isolate'><div style='position:relative;z-index:1'>\
         <div class=two style='position:relative;z-index:9'></div></div>\
         <div class=outer style='position:relative;z-index:2'></div></div>",
    );
    assert_eq!(nested, [TWO, OUTER]);
}

#[test]
fn flex_and_grid_items_have_levels_without_a_position() {
    for display in ["flex", "grid"] {
        let found = order(&format!(
            "<div style='isolation:isolate;display:{display}'>\
             <div class=two style='z-index:2'></div><div class=one style='z-index:1'></div></div>"
        ));
        assert_eq!(found, [ONE, TWO], "{display}");
    }
}

/// A mask holds the levels of its descendants whatever box they are: the
/// overlay of the picture stays under the heading raised above it.
#[test]
fn a_level_in_a_masked_grid_is_over_a_positioned_overlay() {
    let found = order(
        "<style>.at{grid-column:1/-1;grid-row:1/-1}</style>\
         <div style='position:relative;display:grid;\
         mask-image:linear-gradient(to top,#000,#0008)'>\
         <div class='two at' style='position:absolute;inset:0;opacity:.4;\
         mask-image:linear-gradient(#000,#0008)'></div>\
         <div class='one at' style='z-index:1;align-self:center'></div></div>",
    );
    assert_eq!(found, [TWO, ONE]);
}

/// Level zero is painted in tree order: what leaves a card is under the next
/// card, wherever the box it belongs to is laid out.
#[test]
fn a_caption_wider_than_its_card_is_under_the_next_card() {
    for display in ["inline-block", "block;float:left"] {
        for caption in ["bottom:0", "bottom:0;left:0", "left:0", ""] {
            for (wrap, width) in [("", "60px"), ("display:table-cell", "60px"), ("", "20%")] {
                let card = format!("position:relative;width:{width};height:30px");
                let found = order(&format!(
                    "<div style='{wrap}'><div style='font-size:0;width:300px'>\
                     <div style='display:{display};{card}'><a>\
                     <span class=one style='position:absolute;{caption};\
                     width:80px'></span></a></div>\
                     <div style='display:{display};{card}'><a>\
                     <span class=two style='display:inline-block'></span></a></div></div></div>"
                ));
                assert_eq!(found, [ONE, TWO], "{display}, {caption:?}, {wrap:?}");
            }
        }
    }
}
