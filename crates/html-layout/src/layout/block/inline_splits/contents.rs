//! `display: contents` between an inline host and a block: the element has no
//! box, so the block breaks the host's line as a direct child does
//! (css-display-3 §2.5), and the inline pieces keep the element's style.

use super::{breaks_inline, contains_block, split_block_in_inline_dir};
use crate::dom::{Element, Node};
use crate::style::computed::Display;
use std::borrow::Cow;

fn holds_block(node: &Node) -> bool {
    matches!(node, Node::Element(e)
        if e.style.used().reset_box_layout.display == Some(Display::Contents)
            && contains_block(&e.children))
}

/// The children of an inline host with the blocks under `display: contents`
/// lifted to the level of the element itself.
pub(super) fn open(children: &[Node], parent_rtl: bool) -> Cow<'_, [Node]> {
    if !children.iter().any(holds_block) {
        return Cow::Borrowed(children);
    }
    let mut out = Vec::with_capacity(children.len());
    for child in children {
        match child {
            Node::Element(e) if holds_block(child) => pieces(e, parent_rtl, &mut out),
            _ => out.push(child.clone()),
        }
    }
    Cow::Owned(out)
}

fn pieces(e: &Element, parent_rtl: bool, out: &mut Vec<Node>) {
    let rtl = e.style.cascaded().inh.writing.rtl.unwrap_or(parent_rtl);
    let opened = open(&e.children, rtl);
    let mut piece = vec![];
    let flush = |piece: &mut Vec<Node>, out: &mut Vec<Node>| {
        if !piece.is_empty() {
            let mut part = e.clone();
            part.children = std::mem::take(piece).into();
            out.push(Node::Element(part));
        }
    };
    for node in split_block_in_inline_dir(&opened, rtl).iter() {
        match node {
            Node::Element(anon) if anon.tag == "anon-block" => {
                piece.extend(anon.children.iter().cloned());
            }
            block if breaks_inline(block) => {
                flush(&mut piece, out);
                out.push(block.clone());
            }
            _ => piece.push(node.clone()),
        }
    }
    flush(&mut piece, out);
}
