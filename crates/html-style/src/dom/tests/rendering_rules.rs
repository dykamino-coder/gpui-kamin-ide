//! UA hiding and namespace attributes through the document style walk.
use super::{Element, Node, first_element, parse, parse_xml};
use crate::style::computed::{BgSize, ContentVisibility, Display, ImageSource};
use crate::style::values::value::Len;

pub(super) fn find<'a>(nodes: &'a [Node], id: &str) -> &'a Element {
    for node in nodes {
        if let Node::Element(e) = node {
            if e.attr("id") == Some(id) {
                return e;
            }
            if let Some(e) = search(&e.children, id) {
                return e;
            }
        }
    }
    panic!("missing test element {id}")
}

fn search<'a>(nodes: &'a [Node], id: &str) -> Option<&'a Element> {
    for node in nodes {
        if let Node::Element(e) = node {
            if e.attr("id") == Some(id) {
                return Some(e);
            }
            if let Some(e) = search(&e.children, id) {
                return Some(e);
            }
        }
    }
    None
}

#[test]
fn hidden_is_a_ua_rule_with_author_override_and_until_found() {
    let nodes = parse(
        r#"<!doctype html><a id="empty" hidden></a>
        <a id="value" hidden="hidden"></a><a id="invalid" hidden="other"></a>
        <a id="override" hidden style="display:block"></a>
        <div id="find" hidden="UNTIL-FOUND">searchable</div>"#,
        "",
    );
    for id in ["empty", "value", "invalid"] {
        // The style walk omits display:none elements from the rendered tree.
        assert!(search(&nodes, id).is_none(), "{id}");
    }
    assert_eq!(
        find(&nodes, "override")
            .style
            .cascaded()
            .reset_box_layout
            .display,
        Some(Display::Block)
    );
    let found = find(&nodes, "find").style.cascaded();
    assert_ne!(found.reset_box_layout.display, Some(Display::None));
    assert_eq!(
        found.reset_generated.content_visibility,
        ContentVisibility::Hidden
    );
}

#[test]
fn qualified_attribute_keeps_the_other_selector_and_svg_background() {
    let nodes = parse(
        "<body><header><ul><li><a id='logo'></a></li></ul></header></body>",
        r#"
        @namespace epub "urn:example:book";
        @media (prefers-color-scheme: dark) {
            body > header li:first-child > a, img[epub|type~="illustration"] { filter:invert(1) }
        }
        #logo { background:no-repeat center / 100% url(logo.svg);
            display:block; width:180px; height:42px; font-size:0 }
    "#,
    );
    let c = find(&nodes, "logo").style.cascaded();
    assert_eq!(c.reset_effects.filter.unwrap().invert, 1.0);
    assert_eq!(
        c.reset_background.bg_image,
        Some(ImageSource::Url("logo.svg".into()))
    );
    assert_eq!(
        c.reset_background.bg_size,
        BgSize::Fixed(Some(Len::Pct(1.0)), None)
    );
    assert_eq!(c.reset_background.bg_pos.x, Some(Len::Pct(0.5)));
    assert_eq!(c.reset_background.bg_pos.y, Some(Len::Pct(0.5)));
}

#[test]
fn namespace_attributes_match_uri_and_keep_local_name_case() {
    let xml = r#"<root id="root" xmlns:a="urn:Book" xmlns:b="urn:Book" xmlns:c="urn:other">
        <p id="same" b:Type="image link" Type="plain" c:Type="other"/>
        <p id="wrong" c:Type="image"/><p id="lower" a:type="image"/>
    </root>"#;
    let css = r#"@namespace n url("urn:Book");
        [n|Type~="image"] {filter:invert(1)}
        [|Type="plain"] {width:21px}
        [*|Type="other"] {height:31px}
        :is([n|Type~="link"]) {min-width:7px}
        p:nth-child(1 of [n|Type]) {max-width:13px}
        root:has(> :is([n|Type~="image"])) {width:43px}
        root:has([n|Type~="missing"]) {height:99px}
    "#;
    let nodes = parse_xml(xml, css);
    assert_eq!(
        find(&nodes, "root").style.cascaded().reset_box_layout.width,
        Some(Len::Px(43.0))
    );
    assert_eq!(
        find(&nodes, "root")
            .style
            .cascaded()
            .reset_box_layout
            .height,
        None
    );
    let c = find(&nodes, "same").style.cascaded();
    assert_eq!(c.reset_effects.filter.unwrap().invert, 1.0);
    assert_eq!(c.reset_box_layout.width, Some(Len::Px(21.0)));
    assert_eq!(c.reset_box_layout.height, Some(Len::Px(31.0)));
    assert_eq!(c.reset_box_layout.min_width, Some(Len::Px(7.0)));
    assert_eq!(c.reset_box_layout.max_width, Some(Len::Px(13.0)));
    for id in ["wrong", "lower"] {
        assert!(
            find(&nodes, id)
                .style
                .cascaded()
                .reset_effects
                .filter
                .is_none()
        );
    }
}

#[test]
fn undeclared_attribute_prefix_invalidates_an_unforgiving_list() {
    let nodes = parse("<p></p>", "p, [missing|type] {width:17px}");
    assert_eq!(
        first_element(&nodes)
            .style
            .cascaded()
            .reset_box_layout
            .width,
        None
    );
}
