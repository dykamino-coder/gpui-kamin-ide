//! Immutable SVG source and intrinsic dimensions read from its actual XML root.

use super::natural::Intrinsic;
use std::sync::Arc;

/// A vector picture is rasterized at the consumer's requested size.
#[derive(Clone, Debug, PartialEq)]
pub struct VectorImage {
    pub markup: Arc<str>,
    pub natural: Intrinsic,
}

fn document(markup: &str) -> Option<roxmltree::Document<'_>> {
    // Match usvg's XML parser, including entity expansion in root attributes.
    let xml = roxmltree::Document::parse_with_options(
        markup,
        roxmltree::ParsingOptions {
            allow_dtd: true,
            ..Default::default()
        },
    )
    .ok()?;
    (xml.root_element().tag_name().name() == "svg").then_some(xml)
}

/// Opening tag used by the background style scanner.
pub fn root_tag(markup: &str) -> Option<&str> {
    let at = markup.find("<svg")?;
    let end = markup[at..]
        .find('>')
        .map(|e| at + e)
        .unwrap_or(markup.len());
    Some(&markup[at..end])
}

/// A genuine nonpositive viewBox axis disables drawing.
pub fn degenerate_viewbox(markup: &str) -> bool {
    let Some(xml) = document(markup) else {
        return false;
    };
    matches!(
        xml.root_element()
            .attribute("viewBox")
            .map(str::parse::<svgtypes::ViewBox>),
        Some(Err(svgtypes::ViewBoxError::InvalidSize))
    )
}

/// Intrinsic dimensions: root width/height, with viewBox as the ratio fallback.
pub fn svg_size(markup: &str) -> Intrinsic {
    let Some(xml) = document(markup) else {
        return Intrinsic::default();
    };
    let root = xml.root_element();
    // Percentages depend on the destination and are not intrinsic dimensions.
    let side = |name: &str| -> Option<f32> {
        let v = root.attribute(name)?.trim();
        if v.ends_with('%') {
            return None;
        }
        v.trim_end_matches("px")
            .parse()
            .ok()
            .filter(|n: &f32| *n > 0.0)
    };
    let ratio = root
        .attribute("viewBox")
        .and_then(|v| v.parse::<svgtypes::ViewBox>().ok())
        .map(|v| (v.w / v.h) as f32);
    let (w, h) = (side("width"), side("height"));
    Intrinsic {
        w,
        h,
        ratio: match (w, h) {
            (Some(w), Some(h)) => Some(w / h),
            _ => ratio,
        },
    }
}

/// Recognize SVG after an XML declaration or a bounded leading license comment.
pub fn looks_svg(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(4096)];
    std::str::from_utf8(head)
        .ok()
        .is_some_and(|t| t.contains("<svg"))
}
