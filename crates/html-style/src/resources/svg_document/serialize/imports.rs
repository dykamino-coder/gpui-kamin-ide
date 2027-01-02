//! Serialize a definition in its original presentation context.
//! All imports in one drawing share a clip namespace and instance graph.

use super::super::{ClipIds, shared::Source};
use super::{Instances, SerializeCx, ValueCx, escape_attr, write_with};

pub(super) fn write<'a>(
    source: &'a Source,
    out: &mut String,
    ids: &ClipIds,
    doc: &mut Instances<'a>,
    vcx: ValueCx<'_>,
) {
    out.push_str("<g style=\"");
    escape_attr(&source.parent.style(), out);
    out.push_str("\">");
    write_with(
        &source.root,
        out,
        ids,
        SerializeCx::parent(source),
        doc,
        vcx,
    );
    out.push_str("</g>");
}

/// Fingerprint the inherited inputs as well as the element itself.
pub(in crate::resources::svg_document) fn source_markup(
    source: &Source,
    vcx: ValueCx<'_>,
) -> String {
    let mut markup = source.parent.style();
    super::write_element(&source.root, &mut markup, vcx);
    markup
}
