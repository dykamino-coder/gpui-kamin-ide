//! Build the first-letter pseudo in the child plan, before float and line layout.

mod pattern;
mod search;

use crate::dom::{Element, Node};
use crate::layout::options::RenderOpts;
use crate::style::cascade::{
    inherit::inherit,
    materialize::{box_style, materialize},
};
use crate::style::computed::{BoxStyle, Computed};
use search::Part;

fn parent<'a>(mut nodes: &'a mut Vec<Node>, path: &[usize]) -> (&'a mut Vec<Node>, usize) {
    let (&at, ancestors) = path.split_last().unwrap();
    for &idx in ancestors {
        let Node::Element(e) = &mut nodes[idx] else {
            unreachable!()
        };
        nodes = &mut e.children;
    }
    (nodes, at)
}

fn context(nodes: &[Node], path: &[usize], block: &BoxStyle, opts: &RenderOpts) -> BoxStyle {
    let mut list = nodes;
    let mut style = block.clone();
    let line = block.reset_text_box.first_line.as_deref();
    if let Some(first) = line {
        style = BoxStyle::from(first.clone());
    }
    for &idx in &path[..path.len() - 1] {
        let Node::Element(e) = &list[idx] else {
            unreachable!()
        };
        style = if line.is_some() {
            inherit(&style, e.style.cascaded(), opts.cx.vcx())
        } else {
            box_style(&style, &e.style, opts.cx.vcx())
        };
        list = &e.children;
    }
    style
}

/// Keep each contributing source leaf. Move punctuation and combining marks
/// into the same box so a float has a single exclusion area.
fn split(nodes: &mut Vec<Node>, parts: &[Part], owner: usize) -> Vec<Node> {
    let mut content = Vec::with_capacity(parts.len());
    for (index, part) in parts.iter().enumerate().rev() {
        let (siblings, at) = parent(nodes, &part.path);
        let Node::Text(text) = &mut siblings[at] else {
            unreachable!()
        };
        content.push(Node::Text(text.fragment(part.bytes.clone())));
        if index != owner {
            text.drain(part.bytes.clone());
            if text.is_empty() && index > owner {
                siblings.remove(at);
            }
        }
    }
    content.reverse();
    content
}

pub fn wrap(mut nodes: Vec<Node>, block: &BoxStyle, opts: &RenderOpts) -> Vec<Node> {
    let Some(own) = block.reset_text_box.first_letter_own.as_deref() else {
        return nodes;
    };
    let Some((parts, owner)) = search::find(&nodes, block) else {
        return nodes;
    };
    let part = &parts[owner];
    let parent_style = context(&nodes, &part.path, block, opts);
    let content = split(&mut nodes, &parts, owner);
    let (siblings, at) = parent(&mut nodes, &part.path);
    let Node::Text(mut text) = siblings.remove(at) else {
        unreachable!()
    };
    let prefix = text.fragment(0..part.bytes.start);
    text.drain(..part.bytes.end);
    let mut style = own.first_letter_box();
    let placement = crate::layout::float::initial_letter::size(&style, &parent_style, block, opts);
    if let Some(pos) = &placement {
        style.place_initial_letter(block, pos.size, pos.height, pos.offset);
    }
    let mut letter = Element::synthetic("::first-letter", style, Default::default(), content);
    letter.marks.initial_letter = placement.is_some();
    // Use the same inherited computed values and box stage as an authored child.
    let node = Node::Element(letter);
    materialize(
        std::slice::from_ref(&node),
        parent_style.style_rc(),
        opts.cx.vcx(),
    );
    let Node::Element(mut letter) = node else {
        unreachable!()
    };
    letter.inline = letter
        .style
        .used()
        .reset_box_layout
        .float
        .is_none_or(|f| f == 0);
    let mut replacement = Vec::with_capacity(3);
    if !prefix.is_empty() {
        replacement.push(Node::Text(prefix));
    }
    replacement.push(Node::Element(letter));
    for _ in 0..placement.map_or(0, |pos| pos.raise) {
        let mut br = Element::synthetic("br", Computed::default(), Default::default(), vec![]);
        br.inline = true;
        replacement.push(Node::Element(br));
    }
    if !text.is_empty() {
        replacement.push(Node::Text(text));
    }
    siblings.splice(at..at, replacement);
    nodes
}
