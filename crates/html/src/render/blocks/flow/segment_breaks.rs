//! Paragraph admission and the resulting text between inline siblings.

use super::inline_node;
use crate::document::Document;
use crate::dom::{Element, Node};
use crate::style::computed::{BoxStyle, Computed};
use crate::text::inline::{self, Piece};
use gpui::IntoElement;
use std::rc::Rc;

fn div(nodes: &[Node]) -> Option<&Element> {
    nodes.iter().find_map(|n| match n {
        Node::Element(e) if e.tag == "div" => Some(e),
        Node::Element(e) => div(&e.children),
        Node::Text(_) => None,
    })
}

#[test]
fn blank_separators_stay_in_one_paragraph() {
    for tag in ["span", "button"] {
        for sep in [" ", "\n", "\t", "\n\t"] {
            let html = format!("<div><{tag}>A</{tag}>{sep}<{tag}>B</{tag}>\n<p>end</p></div>");
            let doc = Document::builder(&html, "").build().unwrap();
            crate::style::cascade::materialize::materialize(
                doc.nodes(),
                &Rc::new(Computed::default()),
                doc.values(),
            );
            let parent = div(doc.nodes()).unwrap();
            let style = BoxStyle::shared(parent.style.used().style);
            let nodes = &parent.children[..];
            let end = nodes
                .iter()
                .enumerate()
                .position(|(idx, n)| !inline_node(n, &style, false, &nodes[..idx]))
                .unwrap();
            assert_eq!(end, 4, "{html:?}");
            assert!(!inline_node(&nodes[1], &style, false, &[]));
            let run = inline_node::before_block(&nodes[..end], &style);
            assert_eq!(run.len(), 3);
            let mut pieces = inline::collect(
                run,
                &style,
                &mut |e, _| {
                    (e.tag == "button").then(|| Piece::Atom(gpui::Empty.into_any_element()))
                },
                &Default::default(),
            );
            inline::collapse_across_pieces(&mut pieces);
            inline::trim_edge_spaces_solid_atoms(&mut pieces);
            let text: String = pieces
                .iter()
                .map(|piece| match piece {
                    Piece::Text { text, .. } => text.as_str(),
                    Piece::Atom(_) => "\u{fffc}",
                    Piece::Overlay(..) => "",
                })
                .collect();
            assert_eq!(
                text,
                if tag == "button" {
                    "\u{fffc} \u{fffc}"
                } else {
                    "A B"
                },
                "{html:?}"
            );
        }
    }
}

#[test]
fn an_atom_stops_segment_break_context_but_an_overlay_does_not() {
    for (tag, expected) in [("button", "日 本"), ("i", "日本")] {
        let html = format!("<div>日\n<{tag}></{tag}><span>本</span></div>");
        let doc = Document::builder(&html, "i{position:absolute}")
            .build()
            .unwrap();
        crate::style::cascade::materialize::materialize(
            doc.nodes(),
            &Rc::new(Computed::default()),
            doc.values(),
        );
        let parent = div(doc.nodes()).unwrap();
        let style = BoxStyle::shared(parent.style.used().style);
        let pieces = inline::collect(
            &parent.children,
            &style,
            &mut |e, _| match e.tag.as_str() {
                "button" => Some(Piece::Atom(gpui::Empty.into_any_element())),
                "i" => Some(Piece::Overlay(
                    gpui::Empty.into_any_element(),
                    Default::default(),
                )),
                _ => None,
            },
            &Default::default(),
        );
        let text: String = pieces
            .iter()
            .filter_map(|p| match p {
                Piece::Text { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(text, expected);
    }
}

mod consumers;
mod matrix;
