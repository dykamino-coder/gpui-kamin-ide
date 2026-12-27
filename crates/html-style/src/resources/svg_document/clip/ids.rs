//! Идентификаторы без коллизий для определений `<clipPath>`, синтезируемых при сериализации
//! SVG-поддерева для растеризатора.
//!
//! Синтезированный id не должен совпадать ни с одним id автора, и ни одна авторская ссылка не
//! должна на него указывать. Префикс выбирается один раз на сериализуемый документ и передаётся
//! вниз по сериализатору: базовый префикс растёт, пока ни одно значение атрибута или текст
//! документа его не содержит, так что ни авторский id, ни ссылка `url(#…)`/`href` не способны
//! назвать синтезированное определение.

use crate::dom::{Element, Node};

const BASE: &str = "kamin-clip";

/// Id namespace of one serialized SVG document.
pub struct ClipIds {
    prefix: String,
}

impl ClipIds {
    /// Namespace free of every string the author wrote under `root`.
    pub fn for_document(root: &Element) -> ClipIds {
        let mut prefix = BASE.to_string();
        while mentions(root, &prefix) {
            prefix.push('_');
        }
        ClipIds { prefix }
    }

    pub(in crate::resources::svg_document) fn for_values(
        root: &Element,
        vcx: crate::values::ValueCx<'_>,
    ) -> Self {
        let mut ids = Self::for_document(root);
        let reserved = vcx.doc.masks.reserved_prefix.get();
        if ids.prefix.len() < reserved {
            ids.prefix
                .extend(std::iter::repeat_n('_', reserved - ids.prefix.len()));
        }
        ids
    }

    /// Include references in style rules outside this drawing, including
    /// presentation properties the native SVG cascade reads for itself.
    pub(crate) fn rule_prefix(rules: &[crate::style::css::Rule]) -> usize {
        let mut length = BASE.len();
        for decl in rules.iter().flat_map(|r| &r.decls.0) {
            if !(decl.value.contains(BASE)
                || decl.value.contains('\\')
                || decl.value.contains('%') && decl.value.contains('#'))
            {
                continue;
            }
            let mut text = std::borrow::Cow::Borrowed(decl.value.as_str());
            if text.contains('\\') {
                text = std::borrow::Cow::Owned(crate::css_syntax::unescape(&text));
            }
            if text.contains('%') {
                text = std::borrow::Cow::Owned(
                    String::from_utf8_lossy(&crate::resources::loader::data_url::percent_decode(
                        &text,
                    ))
                    .into_owned(),
                );
            }
            for (i, token) in text.match_indices(BASE) {
                let tail = &text[i + token.len()..];
                length =
                    length.max(BASE.len() + 1 + tail.bytes().take_while(|b| *b == b'_').count());
            }
        }
        length
    }

    pub(in crate::resources::svg_document) fn instance(&self, serial: usize) -> String {
        format!("{}-use-{serial}", self.prefix)
    }

    /// Id of a synthesized definition with content hash `hash`.
    pub(super) fn id(&self, hash: u64) -> String {
        format!("{}-{hash:x}", self.prefix)
    }
}

fn image_mentions(image: &crate::style::computed::ImageSource, needle: &str) -> bool {
    use crate::style::computed::ImageSource;
    match image {
        ImageSource::Url(url) | ImageSource::Fallback { url, .. } => contains(url, needle),
        ImageSource::CrossFade(images) => {
            images.iter().any(|(item, _)| image_mentions(item, needle))
        }
        ImageSource::Filter { image, .. } => image_mentions(image, needle),
        _ => false,
    }
}

fn contains(value: &str, needle: &str) -> bool {
    value.contains(needle)
        || (value.contains('%')
            && String::from_utf8_lossy(&crate::resources::loader::data_url::percent_decode(value))
                .contains(needle))
}

fn mentions(e: &Element, needle: &str) -> bool {
    use crate::style::values::svg_paint::SvgPaint;
    let style = e.style.used();
    let group = &style.reset_svg_math;
    [&group.svg_fill, &group.svg_stroke]
        .into_iter()
        .flatten()
        .any(|p| matches!(p,SvgPaint::Server(server) if contains(&server.0,needle)))
        || style
            .reset_effects
            .filter_ref
            .as_ref()
            .is_some_and(|s| contains(s, needle))
        || style
            .reset_mask
            .clip_shape
            .as_ref()
            .is_some_and(|s| contains(s, needle))
        || style
            .reset_mask
            .mask_image
            .iter()
            .flatten()
            .any(|i| image_mentions(i, needle))
        || e.attrs.iter().any(|(_, v)| contains(v, needle))
        || e.children.iter().any(|n| match n {
            Node::Text(t) => t.contains(needle),
            Node::Element(c) => mentions(c, needle),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn el(attrs: Vec<(&str, &str)>, children: Vec<Node>) -> Element {
        Element {
            marks: Default::default(),
            list_item: None,
            node_id: 0,
            anim: None,
            tag: "g".into(),
            style: Default::default(),
            first_letter: None,
            first_line: None,
            children: children.into(),
            attrs: attrs
                .into_iter()
                .map(|(k, v)| (k.into(), v.into()))
                .collect(),
            inline: false,
        }
    }

    #[test]
    fn plain_document_keeps_the_base_prefix() {
        let ids = ClipIds::for_document(&el(vec![("id", "a")], vec![]));
        assert_eq!(ids.id(0xab), "kamin-clip-ab");
    }

    #[test]
    fn synthesized_ids_avoid_author_ids_and_references() {
        let author = el(
            vec![("id", "kamin-clip-ab")],
            vec![Node::Element(el(
                vec![("clip-path", "url(#kamin-clip_-ab)")],
                vec![Node::Text("kamin-clip__".into())],
            ))],
        );
        let fresh = ClipIds::for_document(&author).id(0xab);
        assert_eq!(fresh, "kamin-clip___-ab");
        assert!(!mentions(&author, &fresh));
    }
}
