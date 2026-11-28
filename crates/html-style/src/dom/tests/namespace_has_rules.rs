//! Namespace-aware selector preparation and matching.
use super::super::parse;
use super::super::parse_xml;
use super::rendering_rules::find;
use crate::style::values::value::Len;

#[test]
fn has_marks_keep_each_sheets_namespace_binding() {
    let nodes = parse_xml(
        r#"<root xmlns:a="urn:one" xmlns:b="urn:two">
        <style>@namespace n "urn:two"; p:has([n|Type]) {height:41px}</style>
        <p id="one"><q a:Type="image"/></p>
        <p id="two"><q b:Type="image"/></p></root>"#,
        r#"@namespace n "urn:one"; p:has([n|Type]) {width:37px}"#,
    );
    let one = find(&nodes, "one").style.cascaded();
    let two = find(&nodes, "two").style.cascaded();
    assert_eq!(one.reset_box_layout.width, Some(Len::Px(37.0)));
    assert_eq!(one.reset_box_layout.height, None);
    assert_eq!(two.reset_box_layout.width, None);
    assert_eq!(two.reset_box_layout.height, Some(Len::Px(41.0)));
}

#[test]
fn namespace_prefixes_are_case_sensitive_and_css_escapes_are_decoded() {
    let nodes = parse_xml(
        r#"<root xmlns:a="urn:one"><p id="one" a:Type="image"/></root>"#,
        r#"@namespace N "urn:one";
        [\4e |Type="image"] {width:17px}
        [n|Type] {height:99px}
        [N|Type="IMAGE"] {min-width:99px}"#,
    );
    let c = find(&nodes, "one").style.cascaded();
    assert_eq!(c.reset_box_layout.width, Some(Len::Px(17.0)));
    assert_eq!(c.reset_box_layout.height, None);
    assert_eq!(c.reset_box_layout.min_width, None);
}

#[test]
fn html_colon_attributes_do_not_acquire_an_xml_namespace() {
    let nodes = parse(
        r#"<p id="one" xmlns:n="urn:one" n:type="image"></p>"#,
        r#"@namespace n "urn:one"; [n|type] {width:99px}"#,
    );
    assert_eq!(
        find(&nodes, "one").style.cascaded().reset_box_layout.width,
        None
    );
}
