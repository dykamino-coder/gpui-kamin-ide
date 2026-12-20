//! Nested documents of the build contract: an `<iframe>` or an SVG document
//! image asks the document orchestrator to parse its markup in a document
//! state of its own (HTML §4.8.5) and builds the result as its content.

use crate::document::state::DocState;
use crate::dom::Node;
use crate::dom::outcome::DocumentFailure;
use std::rc::Rc;

/// The colour schemes an embedding owner passes to its nested document.
#[derive(Clone, Copy)]
pub struct EmbeddingScheme {
    pub preferred_dark: bool,
    pub owner_dark: bool,
}

/// A parsed nested document: the tree and its OWN state (rules, root
/// metrics, quirks). Its tree is built inside the `state` scope
/// (`state.enter()`), its elements under `Scoped`.
pub struct Embedded {
    pub nodes: Vec<Node>,
    pub state: Rc<DocState>,
}

/// One nested-document request: the markup, its own viewport (the frame's
/// box: `@media` of the nested document measures it) and what the embedding
/// box decides about print, responsive sizing, scrolling and colour schemes.
pub struct EmbedRequest<'a> {
    pub html: &'a str,
    pub theme_css: &'a str,
    pub viewport: (f32, f32),
    pub print: bool,
    pub responsive: bool,
    pub scrolling: bool,
    pub scheme: Option<EmbeddingScheme>,
    pub fonts: &'a crate::text::metrics::FontContext,
    pub parent: Option<crate::dom::input::Context>,
}

/// The orchestrator's parse of a nested document.
pub(crate) type ParseEmbedded = fn(EmbedRequest<'_>) -> Result<Embedded, DocumentFailure>;

impl super::ChildBuild {
    /// The nested document (`<iframe>`, an SVG document image) of `request`,
    /// parsed in its own document state by the document orchestrator.
    pub(crate) fn embedded(&self, request: EmbedRequest<'_>) -> Result<Embedded, DocumentFailure> {
        (self.embed)(request)
    }
}
