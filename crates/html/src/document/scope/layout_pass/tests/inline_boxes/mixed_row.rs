//! Inline ownership survives the word-and-atom formatting route.

use super::*;

#[gpui::test]
fn sibling_anonymous_flows_keep_distinct_text_outputs(cx: &mut TestAppContext) {
    let rects = query(
        cx,
        "<style>.footer li{display:inline-block;margin:0 1.3em}.footer .block{display:block}</style>\
        <div class='footer'><ul><li class='block'>Last modified</li>\
        <li id='subject'>Page was rendered with <a href='x'>Parsoid</a>.</li>\
        <li class='block'>Text under a <a href='x'>license</a>; additional terms apply.</li>\
        <li><a href='x'>Privacy policy</a></li><li><a href='x'>About</a></li></ul></div>",
    );
    assert!(!rects.is_empty());
    assert!(rects.iter().all(|rect| rect.size.height > px(0.)));
}

#[gpui::test]
fn inline_boxes_in_word_atom_rows_publish_fragments(cx: &mut TestAppContext) {
    for tag in ["span", "ul", "li"] {
        let rects = query(
            cx,
            &format!(
                "<{tag} id='subject' style='display:inline;margin:0;padding:0'>a<span style='display:inline-block;width:10%;height:20px'></span>c</{tag}>"
            ),
        );
        assert!(!rects.is_empty(), "{tag}");
        assert!(rects.iter().all(|rect| rect.size.height > px(0.)), "{tag}");
    }
}

#[gpui::test]
fn word_atom_rows_keep_nested_empty_and_generated_inline_owners(cx: &mut TestAppContext) {
    for contents in [
        "<span id='subject'>a<b>b</b>c<span style='display:inline-block;width:10%;height:20px'></span></span>",
        "a<span id='subject' style='border:2px solid red'></span><span style='display:inline-block;width:10%;height:20px'></span>",
        "<style>#subject::before{content:'generated';display:inline}</style><span id='subject'>a<span style='display:inline-block;width:10%;height:20px'></span>c</span>",
    ] {
        let rects = query(cx, contents);
        assert!(!rects.is_empty(), "{contents}");
        assert!(
            rects.iter().all(|rect| rect.size.height > px(0.)),
            "{contents}"
        );
    }
}
