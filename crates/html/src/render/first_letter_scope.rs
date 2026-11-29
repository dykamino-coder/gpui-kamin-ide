//! Сборка дерева: область действия `::first-letter` — только первая
//! форматированная строка контейнера. `Scope` следит за первым содержимым в
//! потоке: если его даёт блочный потомок, слой маршрутизируется отдельно, а
//! поздние анонимные абзацы собираются уже без `first_letter`.

use crate::dom::Node;
use crate::dom::whitespace::blank_text;
use crate::layout::box_kind::{block_level_in_flow, out_of_flow};
use crate::layout::options::RenderOpts;
use crate::render::paragraph::route::paragraph_probed;
use crate::style::computed::{BoxStyle, Computed, Display};
use gpui::AnyElement;

#[derive(Clone, Copy)]
pub(crate) struct Scope {
    first: bool,
}

impl Scope {
    pub(super) fn new(nodes: &[Node], style: &Computed) -> Self {
        let block = nodes
            .iter()
            .find(|n| {
                in_flow(
                    n,
                    style.inh.text_flow.keep_spaces == Some(true),
                    style.inh.text_flow.preserve_newlines == Some(true),
                )
            })
            .is_some_and(|n| matches!(n, Node::Element(e) if block_level_in_flow(e)));
        // A block descendant supplies the first formatted line; its layer is
        // routed separately. A later anonymous paragraph cannot supply it.
        Self { first: !block }
    }

    pub(super) fn paragraph(
        &mut self,
        nodes: &[Node],
        style: &BoxStyle,
        opts: &RenderOpts,
    ) -> AnyElement {
        let build = |style: &BoxStyle| paragraph_probed(nodes, style, opts);
        let first = self.first;
        if nodes.iter().any(|n| {
            in_flow(
                n,
                style.inh.text_flow.keep_spaces == Some(true),
                style.inh.text_flow.preserve_newlines == Some(true),
            )
        }) {
            self.first = false;
        }
        if first || style.reset_text_box.first_letter.is_none() {
            build(style)
        } else {
            let mut later = style.clone();
            later.reset_text_box.first_letter = None;
            later.reset_text_box.first_letter_own = None;
            build(&later)
        }
    }
}

fn in_flow(node: &Node, spaces: bool, newlines: bool) -> bool {
    match node {
        Node::Text(t) => {
            !blank_text(t) || (spaces && !t.is_empty()) || (newlines && t.contains('\n'))
        }
        Node::Element(e)
            if out_of_flow(&e.style.used())
                || e.style.used().reset_box_layout.display == Some(Display::None)
                || e.style.used().reset_text_box.first_letter_excluded
                || e.tag == "::marker" =>
        {
            false
        }
        Node::Element(e) if e.style.used().reset_box_layout.display == Some(Display::Contents) => {
            e.children.iter().any(|n| {
                gpui::descend(|| {
                    in_flow(
                        n,
                        e.style
                            .cascaded()
                            .inh
                            .text_flow
                            .keep_spaces
                            .unwrap_or(spaces),
                        e.style
                            .cascaded()
                            .inh
                            .text_flow
                            .preserve_newlines
                            .unwrap_or(newlines),
                    )
                })
            })
        }
        Node::Element(e) => e.tag != "wbr",
    }
}
