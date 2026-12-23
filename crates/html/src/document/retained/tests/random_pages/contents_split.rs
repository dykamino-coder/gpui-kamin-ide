//! Blocks under `display: contents` inside an inline box split its line as
//! direct children do. The split used to repeat without end.

use super::super::{frame, open};
use gpui::{TestAppContext, VisualTestContext};

fn quads(cx: &mut VisualTestContext) -> Vec<String> {
    cx.update(|window, _| {
        let quads = window.painted_quads().into_iter();
        quads
            .map(|q| format!("{:?} {:?}", q.bounds, q.background))
            .collect()
    })
}

fn painted(cx: &mut TestAppContext, body: &str) -> Vec<String> {
    let block = "<div style='background:blue;height:9px'>x</div>";
    let page = body.replace('#', block);
    let (_, cx) = open(cx, &page);
    frame(cx);
    quads(cx)
}

#[gpui::test]
fn a_block_under_contents_splits_the_inline_around_it(cx: &mut TestAppContext) {
    let open = "<i style='display:contents;padding:9px;opacity:.5'>";
    for (with, without) in [
        ("<span>(#</i></span>", "<span>#</span>"),
        ("<span>a(b#c</i>d</span>", "<span>ab#cd</span>"),
        ("<b>(<u>1#2</u></i></b>", "<b><u>1#2</u></b>"),
        ("<b>((#</i></i>e</b>", "<b>#e</b>"),
        ("<b>(#</i>(#</i></b>", "<b>##</b>"),
        ("<b dir=rtl>1(2#3</i></b>", "<b dir=rtl>12#3</b>"),
    ] {
        let mark = "border:3px solid red;background:lime";
        let style = |page: &str| {
            page.replace("<b", &format!("<b style='{mark}'"))
                .replace("<span", &format!("<span style='{mark}'"))
        };
        let with = style(with).replace('(', open);
        assert_eq!(painted(cx, &with), painted(cx, &style(without)), "{with}");
    }
}
