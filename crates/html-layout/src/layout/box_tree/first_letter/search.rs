//! Walk just the first eligible line. Paths address the child plan before splitting.

use super::pattern::first_letter_end;
use crate::dom::Node;
use crate::layout::box_kind::{block_level_in_flow, out_of_flow, real_inline, replaced_tag};
use crate::style::computed::{BoxStyle, Display};
use std::ops::Range;

pub(super) struct Part {
    pub path: Vec<usize>,
    pub bytes: Range<usize>,
}

struct Frame<'a> {
    nodes: &'a [Node],
    next: usize,
    preserve: bool,
}

pub(super) fn find(nodes: &[Node], inherited: &BoxStyle) -> Option<(Vec<Part>, usize)> {
    let mut stack = vec![Frame {
        nodes,
        next: 0,
        preserve: inherited.inh.text_flow.preserve_newlines == Some(true),
    }];
    let mut parts = Vec::new();
    let mut length = 0;
    let runs = std::iter::from_fn(|| {
        loop {
            let frame = stack.last_mut()?;
            let Some(node) = frame.nodes.get(frame.next) else {
                stack.pop();
                continue;
            };
            frame.next += 1;
            match node {
                Node::Text(text) => {
                    let raw = text.as_str();
                    let limit = if frame.preserve {
                        raw.find(['\n', '\r'])
                    } else {
                        None
                    };
                    let end = limit.unwrap_or(raw.len());
                    let src = &raw[..end];
                    let src = if parts.is_empty() {
                        src.trim_start_matches(|c: char| {
                            c.is_whitespace() || matches!(c, '\u{200b}' | '\u{feff}')
                        })
                    } else {
                        src
                    };
                    let path = || stack.iter().map(|f| f.next - 1).collect();
                    if !src.is_empty() {
                        parts.push(Part {
                            path: path(),
                            bytes: end - src.len()..end,
                        });
                    }
                    if limit.is_some() {
                        stack.clear();
                    }
                    let offset = length;
                    length += src.len();
                    return Some(src.char_indices().map(move |(i, c)| (offset + i, c)));
                }
                Node::Element(e) => {
                    let style = e.style.used();
                    let display = style.reset_box_layout.display;
                    if display == Some(Display::None)
                        || out_of_flow(&style)
                        || style.reset_text_box.first_letter_excluded
                        || matches!(e.tag.as_str(), "::marker" | "wbr")
                    {
                        continue;
                    }
                    if display != Some(Display::Contents) {
                        if e.tag == "br" || replaced_tag(e) {
                            return None;
                        }
                        if !real_inline(e) {
                            if !parts.is_empty()
                                || !block_level_in_flow(e)
                                || !matches!(
                                    display,
                                    None | Some(Display::Block | Display::ListItem)
                                )
                            {
                                return None;
                            }
                            // No later sibling can contribute to this first line.
                            for outer in &mut stack {
                                outer.nodes = &[];
                            }
                        }
                    }
                    stack.push(Frame {
                        nodes: &e.children,
                        next: 0,
                        preserve: style.inh.text_flow.preserve_newlines == Some(true),
                    });
                }
            }
        }
    });
    let (core, end) = first_letter_end(runs.flatten())?;
    let mut at = 0;
    let mut owner = 0;
    for (idx, part) in parts.iter_mut().enumerate() {
        if at <= core {
            owner = idx;
        }
        let len = part.bytes.len().min(end.saturating_sub(at));
        part.bytes.end = part.bytes.start + len;
        at += len;
    }
    parts.retain(|p| !p.bytes.is_empty());
    Some((parts, owner))
}
