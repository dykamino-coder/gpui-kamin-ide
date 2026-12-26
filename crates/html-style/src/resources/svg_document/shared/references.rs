//! References read from the same URLs that the SVG serializer exports.

use crate::dom::Element;
use crate::style::values::svg_paint::{SvgPaint, local_url, server_url};

fn collect(url: &str, out: &mut Vec<String>) {
    if let Some(id) = local_url(url).strip_prefix('#') {
        out.push(id.to_owned());
    }
}

pub(super) fn paint(value: &SvgPaint, out: &mut Vec<String>) {
    if let SvgPaint::Server(server) = value {
        collect(&server.0, out);
    }
}

pub(super) fn references(e: &Element, out: &mut Vec<String>) {
    for (name, value) in &e.attrs {
        match name.as_str() {
            "href" | "xlink:href" if !matches!(e.tag.as_str(), "a" | "image") => {
                collect(value, out)
            }
            "style" => {
                for decl in crate::style::css::lexical_decls(value) {
                    if !super::super::serialize::is_presented(&decl.name) {
                        urls(&decl.name, &decl.value, |_, _, url| collect(url, out));
                    }
                }
            }
            "fill" | "stroke" => {}
            _ => urls(name, value, |_, _, url| collect(url, out)),
        }
    }
    let style = e.style.used();
    let group = &style.reset_svg_math;
    for p in [&group.svg_fill, &group.svg_stroke].into_iter().flatten() {
        paint(p, out);
    }
}

fn urls(name: &str, value: &str, mut found: impl FnMut(usize, usize, &str)) {
    if !matches!(
        name,
        "filter"
            | "mask"
            | "mask-image"
            | "clip-path"
            | "cursor"
            | "marker"
            | "marker-start"
            | "marker-mid"
            | "marker-end"
    ) {
        return;
    }
    let mut rest = value;
    while let Some(i) = rest.find(['u', 'U']) {
        rest = &rest[i..];
        if crate::css_syntax::at_url(rest) {
            if let Some((target, tail)) = server_url(rest) {
                found(value.len() - rest.len(), value.len() - tail.len(), &target);
                rest = tail;
            } else {
                rest = &rest[crate::css_syntax::skip_url(rest)..];
            }
        } else {
            rest = &rest[1..];
        }
    }
}

/// Non-paint attributes use the same fragment normalization as typed paints.
pub(in crate::resources::svg_document) fn exported<'a>(
    name: &str,
    value: &'a str,
) -> std::borrow::Cow<'a, str> {
    use std::borrow::Cow;
    if !value.contains(['%', '\\']) {
        return Cow::Borrowed(value);
    }
    let mut output = String::new();
    let mut start = 0;
    urls(name, value, |from, to, target| {
        let url = local_url(target);
        if url.starts_with('#') {
            output.push_str(&value[start..from]);
            output.push_str(&crate::style::values::svg_paint::serialize_url(&url));
            start = to;
        }
    });
    if start == 0 {
        return Cow::Borrowed(value);
    }
    output.push_str(&value[start..]);
    Cow::Owned(output)
}
