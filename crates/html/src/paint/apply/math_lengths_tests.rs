//! Length-percentage comparisons retain their tree through cascade and native layout.

use super::*;
use crate::style::computed::Computed;
use crate::style::css::{Media, parse_decls};
use gpui::{AvailableSpace, Refineable, Style, point, px, size};

fn computed(css: &str, vcx: ValueCx<'_>) -> BoxStyle {
    let mut c = Computed::default();
    c.apply_decls(&parse_decls(css), vcx);
    let mut c = BoxStyle::from(c);
    c.cb_height_def = true;
    c
}

fn native(c: &BoxStyle, vcx: ValueCx<'_>) -> Style {
    let mut div = super::super::apply(gpui::div(), c, vcx);
    let mut style = Style::default();
    style.refine(div.style());
    style
}

#[test]
fn math_length_percentages_keep_comparisons_until_layout() {
    let doc = crate::document::state::DocState::new(Media::default());
    let vcx = doc.values();
    println!(
        "size_of Len={} Computed={} BoxStyle={}",
        std::mem::size_of::<Len>(),
        std::mem::size_of::<Computed>(),
        std::mem::size_of::<BoxStyle>()
    );
    for (raw, basis, expected) in [
        ("max(24px, calc(50% - 630px))", 2000.0, 370.0),
        ("max(24px, 18.5%)", 2000.0, 370.0),
        ("min(300px, 50%)", 400.0, 200.0),
        ("clamp(10%, 120px, 80%)", 1000.0, 120.0),
        ("clamp(80%, 120px, 10%)", 1000.0, 800.0),
        ("calc(2 * max(24px, min(25%, 100px)) + 3px)", 200.0, 103.0),
    ] {
        let length = Len::parse_mixed(raw, vcx).unwrap_or_else(|| panic!("discarded: {raw}"));
        let cx = LenCx {
            basis: Some(basis),
            font: Some(FontCx::FALLBACK),
            viewport: None,
        };
        assert_eq!(cx.px(length, vcx), Some(expected), "{raw}");
        assert_eq!(
            LenCx::default().px(length, vcx),
            None,
            "without a basis: {raw}"
        );
    }
    assert_eq!(std::mem::size_of::<Len>(), 12);
    assert_eq!(std::mem::size_of::<Computed>(), 152);
    assert_eq!(std::mem::size_of::<BoxStyle>(), 464);
    let mut div = super::super::apply(
        gpui::div(),
        &computed("width:max(24px,50%);padding:max(12px,10%)", vcx),
        vcx,
    );
    assert!(
        div.style()
            .layout_calculations
            .as_ref()
            .unwrap()
            .values
            .is_some()
    );
    div = super::super::apply(div, &computed("width:50%;padding:24px", vcx), vcx);
    assert!(
        div.style()
            .layout_calculations
            .as_ref()
            .unwrap()
            .values
            .is_none()
    );
}

#[gpui::test]
fn math_length_percentages_resolve_every_layout_property(cx: &mut gpui::TestAppContext) {
    let cx = cx.add_empty_window();
    cx.draw(
        point(px(0.), px(0.)),
        size(px(2000.), px(600.)),
        |window, app| {
            let doc = crate::document::state::DocState::new(Media::default());
            let vcx = doc.values();
            for (expression, expected, gap) in [
                ("max(24px, calc(50% - 630px))", 370., 24.),
                ("min(400px, 20%)", 400., 200.),
                ("clamp(10%, 300px, 80%)", 300., 300.),
            ] {
                for property in [
                    "padding-left",
                    "margin-left",
                    "width",
                    "max-width",
                    "left",
                    "gap",
                ] {
                    let base = match property {
                        "max-width" => "width:1000px",
                        "left" => "position:relative;width:100px",
                        "gap" => "display:flex;width:1000px",
                        _ => "width:100px",
                    };
                    let css = format!("display:block;height:100px;{base};{property}:{expression}");
                    let probe_style = || Style {
                        size: size(px(10.).into(), px(10.).into()),
                        flex_shrink: 0.,
                        ..Style::default()
                    };
                    let a = window.request_layout(probe_style(), [], app);
                    let b = window.request_layout(probe_style(), [], app);
                    let leaf =
                        window.request_layout(native(&computed(&css, vcx), vcx), [a, b], app);
                    let root = window.request_layout(
                        native(
                            &computed("display:block;width:2000px;height:600px", vcx),
                            vcx,
                        ),
                        [leaf],
                        app,
                    );
                    window.compute_layout(
                        root,
                        size(
                            AvailableSpace::Definite(px(2000.)),
                            AvailableSpace::Definite(px(600.)),
                        ),
                        app,
                    );
                    let l = window.layout_bounds(leaf);
                    let a = window.layout_bounds(a);
                    let b = window.layout_bounds(b);
                    let actual = match property {
                        "padding-left" => a.origin.x,
                        "margin-left" | "left" => l.origin.x,
                        "gap" => b.origin.x - a.origin.x - px(10.),
                        _ => l.size.width,
                    };
                    assert_eq!(
                        actual,
                        px(if property == "gap" { gap } else { expected }),
                        "{css}"
                    );
                }
            }
            gpui::div()
        },
    );
}

#[gpui::test]
fn math_length_percentages_follow_containing_inline_axis(cx: &mut gpui::TestAppContext) {
    let cx = cx.add_empty_window();
    cx.draw(point(px(0.), px(0.)), size(px(1000.), px(400.)), |window, app| {
        let doc = crate::document::state::DocState::new(Media::default());
        let vcx = doc.values();
        for (mode, child_mode, direction, expected) in [("horizontal-tb", "horizontal-tb", "ltr", 250.), ("horizontal-tb", "horizontal-tb", "rtl", 250.), ("vertical-rl", "vertical-rl", "ltr", 100.), ("vertical-rl", "vertical-rl", "rtl", 100.), ("vertical-rl", "horizontal-tb", "ltr", 100.), ("horizontal-tb", "vertical-rl", "rtl", 250.), ("sideways-lr", "sideways-lr", "ltr", 100.)] {
            let mut widths = Vec::new();
            for value in ["max(24px,25%)", "25%"] {
            let child = format!("display:block;width:40px;height:40px;writing-mode:{child_mode};direction:{direction};padding-left:{value}");
            let probe = window.request_layout(Style { size: size(px(10.).into(), px(10.).into()), ..Style::default() }, [], app);
            let leaf = window.request_layout(native(&computed(&child, vcx), vcx), [probe], app);
            let css = format!("display:block;width:1000px;height:400px;writing-mode:{mode};direction:{direction}");
            let root = window.request_layout(native(&computed(&css, vcx), vcx), [leaf], app);
            window.compute_layout(root, size(AvailableSpace::Definite(px(1000.)), AvailableSpace::Definite(px(400.))), app);
            widths.push(window.layout_size_unrounded(leaf).width);
            }
            assert_eq!(widths[0], widths[1], "percentage equivalence: {mode} / {child_mode} {direction}");
            if mode == child_mode {
                assert_eq!(widths[0], px(40. + expected), "{mode} {direction}");
            }
        }
        gpui::div()
    });
}

#[test]
fn math_length_percentages_substitute_nested_variables_and_keep_document_ownership() {
    for (value, expected) in [("1260px", 370.), ("1660px", 170.)] {
        let parsed = crate::document::parsed::parse(
            &format!(
                "<div style='--x:{value};padding-left:calc(2 * max(12px, calc(25% - var(--x) / 4)))'></div>"
            ),
            "",
        );
        let vcx = parsed.values();
        crate::style::cascade::materialize::materialize(
            &parsed,
            &std::rc::Rc::new(Computed::default()),
            vcx,
        );
        let mut nodes: Vec<_> = parsed.iter().collect();
        let e = loop {
            let Some(node) = nodes.pop() else {
                panic!("div element")
            };
            if let crate::dom::Node::Element(e) = node {
                if e.tag == "div" {
                    break e;
                }
                nodes.extend(e.children.iter());
            }
        };
        let c = e.style.used();
        let length = c
            .reset_box_layout
            .padding
            .left
            .expect("declaration retained");
        let cx = LenCx {
            basis: Some(2000.),
            font: Some(FontCx::FALLBACK),
            viewport: None,
        };
        assert_eq!(cx.px(length, vcx), Some(expected));
        let expression = cx.math_expression(length, vcx).unwrap();
        drop(parsed);
        assert_eq!(expression.evaluate(2000.), Some(expected));
    }
}

#[test]
fn math_length_percentages_indefinite_height_keeps_percentage_behavior() {
    let doc = crate::document::state::DocState::new(Media::default());
    let vcx = doc.values();
    for value in ["50%", "max(24px, 50%)", "clamp(10%, 120px, 80%)"] {
        let mut c = computed(
            &format!("height:{value};max-height:{value};position:relative;top:{value}"),
            vcx,
        );
        assert!(c.reset_box_layout.height.is_some(), "discarded: {value}");
        c.cb_height_def = false;
        let s = native(&c, vcx);
        assert_eq!(s.size.height, gpui::Length::Auto);
        assert_eq!(s.max_size.height, gpui::Length::Auto);
        assert_eq!(s.inset.top, gpui::Length::Auto);
    }
}
