//! An anonymous text group owns one IFC; its byte cursor needs no build ordinal.
use crate::dom::Node;
use crate::layout::fragment::{
    flow::{FlowMeasure, inline::Cursor},
    paginate::watch::Watched,
};
use crate::layout::options::RenderOpts;
use crate::layout::page::page_stack::InlinePaint;
use crate::style::computed::BoxStyle;
use gpui::{IntoElement, ParentElement};
use std::rc::Rc;

pub(super) fn paint_inline(
    opts: &RenderOpts,
    root: &BoxStyle,
    group: &[Node],
    padding: (f32, f32, f32),
) -> Option<InlinePaint> {
    if root.wm().vertical()
        || root.reset_text_box.first_line.is_some()
        || crate::text::paragraph::rules(root).is_none()
        || !group.iter().all(|node| matches!(node, Node::Text(_)))
        || !group
            .iter()
            .any(|node| matches!(node, Node::Text(text) if !text.trim().is_empty()))
    {
        return None;
    }
    let opts = opts.clone();
    let root = root.clone();
    let group = group.to_vec();
    Some(Rc::new(move |space, offset, input| {
        let first = input.as_ref().is_none_or(|token| token.seq == 0);
        let above = if first { padding.2 } else { 0.0 };
        // Start edges reduce the IFC budget but do not make an empty page nonempty.
        // A negative sibling margin increases the room above the page origin.
        let paragraph_space = crate::layout::fragment::token::Space {
            block_size: space
                .block_size
                .map(|height| height - above - offset.min(0.0)),
            ..space
        };
        let cursor = Rc::new(Cursor::for_fragment(
            paragraph_space,
            offset.max(0.0),
            input,
        )?);
        let mut opts = opts.clone();
        opts.frag.watch = Some(Watched::with_flow(Rc::new(FlowMeasure::for_fragment(
            cursor.clone(),
        ))));
        let paragraph = opts.cx.contracts.build.paragraph(&group, &root, &opts);
        let element = super::frame::wrap((padding.0, padding.1, above), 0.0, first, None)
            .child(paragraph)
            .into_any_element();
        Ok((element, cursor))
    }))
}

#[cfg(test)]
mod tests;
