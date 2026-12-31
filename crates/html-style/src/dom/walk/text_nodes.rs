//! Text nodes during the walk: which white space reaches the box tree.
//!
//! A node is blank by CSS when it holds only collapsible characters (space, tab,
//! CR, LF; an ideographic U+3000 is not one). Under `white-space: pre*` every node
//! is kept. Otherwise a blank node goes on as it is written: whether a line break
//! becomes a space or nothing depends on the characters around it (css-text-3
//! §4.1.3), which the paragraph knows. Join adjacent text nodes across comments.

use crate::dom::*;
use markup5ever_rcdom::{Handle, NodeData};

pub(super) fn walk_text(text: Text, preserve: bool, out: &mut super::kids::Kids) {
    match out.last_mut() {
        Some(Node::Text(prev)) if !preserve => prev.append(&text),
        _ => out.push(Node::Text(text)),
    }
}

/// Reserve for all potential boxes, including isolated tabs and line breaks.
/// Adjacent text can still coalesce across comments during the walk.
pub(super) fn kept_children_hint(handle: &Handle, hidden: bool) -> usize {
    if hidden {
        return 0;
    }
    handle
        .children
        .borrow()
        .iter()
        .filter(|h| matches!(h.data, NodeData::Element { .. } | NodeData::Text { .. }))
        .count()
}

#[cfg(test)]
mod tests {
    use super::kept_children_hint;
    use html5ever::tendril::TendrilSink;

    #[test]
    fn children_hint_counts_text_and_elements_only() {
        let dom =
            html5ever::parse_document(markup5ever_rcdom::RcDom::default(), Default::default())
                .one("<body>\n<p>a</p>\n<!-- c -->\n<p>b</p> <i>x</i>\n\t</body>");
        let html = dom.document.children.borrow()[0].clone();
        let body = html.children.borrow()[1].clone();
        // Three elements and five text nodes.
        assert_eq!(kept_children_hint(&body, false), 8);
        assert_eq!(kept_children_hint(&body, true), 0);
    }

    /// The tags and texts of the boxes with literal whitespace.
    fn kept(body: &str) -> String {
        let css = "b{display:inline-block}i{position:absolute}u{float:left}";
        let parsed = crate::dom::fixture_parse::parse(body, css);
        fn write(nodes: &[crate::dom::Node], out: &mut String) {
            for node in nodes {
                match node {
                    crate::dom::Node::Text(t) => out.push_str(t),
                    crate::dom::Node::Element(e) => {
                        out.push_str(&e.tag);
                        write(&e.children, out);
                    }
                }
            }
        }
        let mut out = String::new();
        write(&parsed.nodes, &mut out);
        out
    }

    #[test]
    fn the_walk_keeps_literal_whitespace() {
        for (html, boxes) in [
            ("<b></b>\n<b></b>", "b\nb"),
            ("<b></b>\n\t<!-- c -->\n<button></button>", "b\n\t\nbutton"),
            ("<span>a</span>\n<span>b</span>", "spana\nspanb"),
            ("a<span>\n<b></b></span>", "aspan\nb"),
            ("<b></b>\n<i></i>\n<b></b>", "b\ni\nb"),
            ("<b></b><u></u>\n<b></b>", "bu\nb"),
            ("<p>a</p>\n<p>b</p>\n<b></b>", "pa\npb\nb"),
            ("a<br>\n<b></b>", "abr\nb"),
        ] {
            assert_eq!(kept(html), format!("htmlbody{boxes}"), "{html}");
        }
    }

    /// A line break is not a space yet: beside a zero width space it vanishes.
    #[test]
    fn a_comment_does_not_turn_a_line_break_into_a_space() {
        let plain = kept("a&#8203;\nb");
        assert_eq!(plain, "htmlbodya\u{200b}\nb");
        assert_eq!(kept("a&#8203;<!---->\n<!---->b"), plain);
        assert_eq!(
            kept("a&#8203;<!----> <!---->b"),
            "htmlbodya\u{200b} b",
            "a space stays one"
        );
    }
}
