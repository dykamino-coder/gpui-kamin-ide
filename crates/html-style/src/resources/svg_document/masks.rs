//! SVG-ресурсы принадлежат документу; отложенные группы хранят неизменяемые определения.

use super::shared::SharedElements;
use crate::dom::{Element, Node};
use crate::values::ValueCx;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

#[derive(Default)]
pub struct MaskResources {
    collected: RefCell<Collected>,
    /// The elements drawings name in hidden parts of the document.
    apart: Cell<Vec<Element>>,
    prepared: Cell<bool>,
}

/// What one walk of the tree has found.
#[derive(Default)]
struct Collected {
    definitions: Arc<MaskDefinitions>,
    shared: Rc<SharedElements>,
    generation: u64,
}

#[derive(Default)]
pub struct MaskDefinitions(HashMap<String, MaskDefinition>);

pub struct MaskDefinition {
    pub markup: String,
    pub alpha: bool,
}

impl MaskDefinitions {
    pub fn get(&self, id: &str) -> Option<&MaskDefinition> {
        self.0.get(id)
    }
}

impl MaskResources {
    pub fn definitions(&self) -> Arc<MaskDefinitions> {
        self.collected.borrow().definitions.clone()
    }

    /// The build of the document gives what its walk styled apart
    /// (`dom::walk::referred`).
    pub(crate) fn set_apart(&self, apart: Vec<Element>) {
        self.apart.set(apart);
    }

    /// What the drawings of the document take from one another.
    pub fn shared(&self) -> Rc<SharedElements> {
        self.collected.borrow().shared.clone()
    }

    /// The content of every definition: a box is drawn with them, but its own
    /// values do not tell that one has changed.
    pub fn generation(&self) -> u64 {
        self.collected.borrow().generation
    }

    /// The definitions hold for a tree with other values of `node`.
    pub fn apart_from(&self, node: u64) -> bool {
        !self.collected.borrow().shared.holds(node)
    }

    pub fn markup(&self, id: &str) -> Option<String> {
        let collected = self.collected.borrow();
        collected.definitions.get(id).map(|d| d.markup.clone())
    }

    pub fn prepare(&self, nodes: &[Node], vcx: ValueCx<'_>) {
        if !self.prepared.get() {
            self.collect(nodes, vcx);
        }
    }

    /// Rebuild before tree construction, including updates at the same node address.
    /// Old groups keep their own Arc until their deferred paint has finished.
    pub fn collect(&self, nodes: &[Node], vcx: ValueCx<'_>) {
        crate::work::add!(FullTreeWalks, 1);
        fn walk(nodes: &[Node], out: &mut MaskDefinitions, vcx: ValueCx<'_>) {
            for n in nodes {
                crate::work::add!(TreeNodesVisited, 1);
                let Node::Element(e) = n else { continue };
                let tag = e.tag.to_ascii_lowercase();
                if (tag == "mask" || tag == "clippath")
                    && let Some(id) = e.attr("id")
                {
                    let mut markup = String::new();
                    let ids = crate::resources::svg_document::ClipIds::for_document(e);
                    for c in &e.children {
                        if let Node::Element(el) = c {
                            crate::resources::svg_document::serialize::write_in(
                                el,
                                &mut markup,
                                &ids,
                                vcx,
                            );
                        }
                    }
                    out.0.insert(
                        id.to_string(),
                        MaskDefinition {
                            markup,
                            alpha: tag == "mask"
                                && e.style.used().reset_mask.mask_type_alpha == Some(true),
                        },
                    );
                }
                if tag == "filter"
                    && let Some(id) = e.attr("id")
                {
                    let mut markup = String::new();
                    crate::resources::svg_document::serialize::write_element(e, &mut markup, vcx);
                    out.0.insert(
                        format!("filter:{id}"),
                        MaskDefinition {
                            markup,
                            alpha: false,
                        },
                    );
                }
                walk(&e.children, out, vcx);
            }
        }
        let mut definitions = MaskDefinitions::default();
        walk(nodes, &mut definitions, vcx);
        let apart = self.apart.take();
        let shared = SharedElements::of(nodes, &apart, vcx);
        self.apart.set(apart);
        *self.collected.borrow_mut() = Collected {
            generation: content_hash(&definitions, &shared),
            definitions: Arc::new(definitions),
            shared: Rc::new(shared),
        };
        self.prepared.set(true);
    }
}

/// Equal content gives an equal number, in whatever order the maps hold it;
/// a document without definitions has zero.
fn content_hash(definitions: &MaskDefinitions, shared: &SharedElements) -> u64 {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let hash = |content: (&str, &str, bool)| {
        let mut hasher = DefaultHasher::new();
        content.hash(&mut hasher);
        hasher.finish()
    };
    let own = definitions.0.iter();
    let own = own.map(|(id, d)| hash((id, &d.markup, d.alpha)));
    let taken = shared
        .markups()
        .map(|(id, markup)| hash((id, markup, false)));
    own.chain(taken).fold(0, u64::wrapping_add)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::style::css::Media;
    use crate::values::DocumentValues;

    fn nodes(alpha: bool, fill: &str, doc: &std::rc::Rc<DocumentValues>) -> Vec<Node> {
        let mode = if alpha { "alpha" } else { "luminance" };
        crate::dom::parse_current(
            &format!(
                "<svg><mask id='m' style='mask-type:{mode}'><rect width='20' height='20' fill='{fill}'/></mask><clipPath id='c'><rect width='10' height='20'/></clipPath><filter id='f'><feFlood flood-color='{fill}'/></filter></svg>"
            ),
            "",
            Media::default(),
            doc,
        )
    }

    #[test]
    fn delayed_masks_keep_markup_and_alpha_after_other_documents_and_rebuilds() {
        let doc = DocumentValues::detached(Media::default());
        let vcx = doc.values();
        let a = MaskResources::default();
        a.collect(&nodes(true, "red", &doc), vcx);
        let retained = a.definitions();
        let markup = retained.get("m").unwrap().markup.clone();
        assert!(retained.get("m").unwrap().alpha);
        assert!(!retained.get("c").unwrap().alpha);
        assert!(retained.get("filter:f").is_some());
        let b = MaskResources::default();
        b.collect(&nodes(false, "blue", &doc), vcx);
        assert!(!b.definitions().get("m").unwrap().alpha);
        assert_ne!(b.definitions().get("m").unwrap().markup, markup);
        // Rebuilding resources must not invalidate a retained group, regardless of count.
        for _ in 0..1002 {
            a.collect(&[], vcx);
        }
        assert!(a.definitions().get("m").is_none());
        assert_eq!(retained.get("m").unwrap().markup, markup);
        assert!(retained.get("m").unwrap().alpha);
    }

    #[test]
    fn rebuild_reads_changes_at_the_same_node_address() {
        fn recolor(nodes: &mut [Node]) {
            for n in nodes {
                if let Node::Element(e) = n {
                    // A painted attribute outside the cascade (`fill` is a
                    // cascaded property, re-read only by a restyle).
                    if e.tag == "rect" {
                        e.attrs.retain(|(k, _)| k != "width");
                        e.attrs.push(("width".into(), "15".into()));
                    }
                    recolor(&mut e.children);
                }
            }
        }
        let doc = DocumentValues::detached(Media::default());
        let vcx = doc.values();
        let context = MaskResources::default();
        let mut nodes = nodes(false, "red", &doc);
        let address = nodes.as_ptr();
        context.collect(&nodes, vcx);
        let before = context.definitions();
        recolor(&mut nodes);
        assert_eq!(nodes.as_ptr(), address);
        context.collect(&nodes, vcx);
        assert_ne!(
            before.get("m").unwrap().markup,
            context.definitions().get("m").unwrap().markup
        );
    }
}
