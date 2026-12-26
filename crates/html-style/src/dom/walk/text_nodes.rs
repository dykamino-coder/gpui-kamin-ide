//! Text nodes during the walk: which white space reaches the box tree.
//!
//! A node is blank by CSS when it holds only collapsible characters (space, tab,
//! CR, LF; an ideographic U+3000 is not one). Under `white-space: pre*` every node
//! is kept. Otherwise a blank node goes on as it is written: whether a line break
//! becomes a space or nothing depends on the characters around it (css-text-3
//! §4.1.3), which the paragraph knows. Only a line that is certain to start there
//! drops it. Adjacent text nodes are joined, so that a comment between them does
//! not leave two spaces.

use crate::dom::whitespace::blank_text;
use crate::dom::*;
use crate::style::computed::Display;
use markup5ever_rcdom::{Handle, NodeData};

pub(super) fn walk_text(text: Text, preserve: bool, out: &mut super::kids::Kids) {
    let markup_only = !preserve && blank_text(&text) && !text.contains(' ');
    if markup_only && out.last().is_some_and(ends_line) {
        return;
    }
    match out.last_mut() {
        Some(Node::Text(prev)) if !preserve => prev.append(&text),
        _ => out.push(Node::Text(text)),
    }
}

/// Whether the content after `node` starts a new line, where white space collapses
/// away (css-text-3 §4.1.2): after a line break and after an in-flow block-level box.
fn ends_line(node: &Node) -> bool {
    let Node::Element(e) = node else { return false };
    let style = e.style.cascaded();
    let block = match style.reset_box_layout.display {
        None => !e.inline,
        Some(display) => {
            matches!(
                display,
                Display::Block | Display::ListItem | Display::Table | Display::Flex | Display::Grid
            ) && style.reset_context.inline_display != Some(true)
        }
    };
    e.tag == "br" || block && !crate::style::flow::out_of_flow(style)
}

/// Estimate of the children `walk` keeps for `handle` (0 when the box is hidden):
/// elements and text nodes that are not pure markup line breaks or tabs
/// (`walk_text` drops those between blocks outside `white-space: pre*`). Used as the box
/// children capacity: counting every DOM child over-reserves for the newline
/// nodes between block siblings (one per element in pretty-printed markup).
pub(super) fn kept_children_hint(handle: &Handle, hidden: bool) -> usize {
    if hidden {
        return 0;
    }
    handle
        .children
        .borrow()
        .iter()
        .filter(|h| match &h.data {
            NodeData::Element { .. } => true,
            NodeData::Text { contents } => contents
                .borrow()
                .chars()
                .any(|c| !matches!(c, '\t' | '\r' | '\n')),
            _ => false,
        })
        .count()
}

#[cfg(test)]
mod tests {
    use super::kept_children_hint;
    use html5ever::tendril::TendrilSink;

    #[test]
    fn children_hint_skips_markup_newlines_and_comments_but_keeps_spaces() {
        let dom =
            html5ever::parse_document(markup5ever_rcdom::RcDom::default(), Default::default())
                .one("<body>\n<p>a</p>\n<!-- c -->\n<p>b</p> <i>x</i>\n\t</body>");
        let html = dom.document.children.borrow()[0].clone();
        let body = html.children.borrow()[1].clone();
        // p, p, " " (a space between inline siblings survives), i
        assert_eq!(kept_children_hint(&body, false), 4);
        assert_eq!(kept_children_hint(&body, true), 0);
    }

    /// The tags and texts of the boxes, `_` for a space between them.
    fn kept(body: &str) -> String {
        let css = "b{display:inline-block}i{position:absolute}u{float:left}";
        let parsed = crate::dom::fixture_parse::parse(body, css);
        fn write(nodes: &[crate::dom::Node], out: &mut String) {
            for node in nodes {
                match node {
                    crate::dom::Node::Text(t) if crate::dom::whitespace::blank_text(t) => {
                        out.push('_')
                    }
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
    fn a_line_break_in_the_markup_is_a_space_wherever_a_line_goes_on() {
        for (html, boxes) in [
            ("<b></b>\n<b></b>", "b_b"),
            ("<b></b>\n\t<!-- c -->\n<button></button>", "b_button"),
            ("<span>a</span>\n<span>b</span>", "spana_spanb"),
            ("a<span>\n<b></b></span>", "aspan_b"),
            ("<b></b>\n<i></i>\n<b></b>", "b_i_b"),
            ("<b></b><u></u>\n<b></b>", "bu_b"),
            ("<p>a</p>\n<p>b</p>\n<b></b>", "papbb"),
            ("a<br>\n<b></b>", "abrb"),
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
