//! Instance-dependent lengths, author references and native geometry.

use super::viewport_tests::output;
const SIZE: (f32, f32) = (200., 100.);

fn pixels(out: &str) -> Vec<u8> {
    let tree = resvg::usvg::Tree::from_str(out, &Default::default()).unwrap();
    let mut pix = resvg::tiny_skia::Pixmap::new(200, 100).unwrap();
    resvg::render(&tree, Default::default(), &mut pix.as_mut());
    pix.take()
}

const PAIR: &str = r##"<svg width="200" height="100" style="font-size:16px"><defs><symbol id="s" width="4em" height="2em" viewBox="0 0 4 2"><rect width="4" height="2" fill="red"/></symbol></defs><use href="#s" style="font-size:10px"/><use href="#s" x="100" style="font-size:20px"/></svg>"##;

#[test]
fn each_instance_sizes_in_its_own_font() {
    let doc = crate::values::DocumentValues::detached(Default::default());
    let ex = |px| crate::style::font_metrics::horizontal("", px, doc.values()).1;
    for (unit, a, b) in [
        ("em", 10., 20.),
        ("rem", 16., 16.),
        ("ex", ex(10.), ex(20.)),
        ("calc", 10., 20.),
    ] {
        let page = if unit == "calc" {
            PAIR.replace("4em", "calc(2em + 10%)")
                .replace("2em\"", "calc(1em + 10%)\"")
        } else {
            PAIR.replace("em\"", &format!("{unit}\""))
        };
        let out = output(&page, SIZE);
        let data = pixels(&out);
        for (offset, px) in [(0, a), (100, b)] {
            let width = if unit == "calc" {
                2. * px + 20.
            } else {
                4. * px
            };
            let count = data
                .chunks_exact(4)
                .skip(offset)
                .take(100)
                .filter(|p| p[3] != 0)
                .count();
            assert!(
                (count as f32 - width).abs() < 1.,
                "{unit} {offset} {count} {out}"
            );
        }
    }
}

#[test]
fn an_instance_viewport_and_paint_travel_together() {
    let page = r##"<svg width="200" height="100"><defs><symbol id="s" width="4em" height="2em"><rect width="5" height="5" fill="color-mix(in srgb,currentColor,blue)" style="translate:50% 0"/></symbol></defs><use href="#s" style="font-size:10px;color:red"/><use href="#s" x="100" style="font-size:20px;color:blue"/></svg>"##;
    let out = output(page, SIZE);
    let data = pixels(&out);
    assert!(data[20 * 4] > 0 && data[140 * 4 + 2] == 255, "{out}");
}

const RULE: &str = r##"<style>#p{fill:url(#kamin-clip-use-1) red}</style><svg width="200" height="100"><defs><symbol id="s"><rect width="5" height="5" style="translate:50% 0"/></symbol></defs><use href="#s" width="80" height="40"/><rect id="p" y="60" width="10" height="10"/></svg>"##;

#[test]
fn external_paint_server_keeps_its_fallback() {
    let out = output(RULE, SIZE);
    let data = pixels(&out);
    assert_eq!(data[60 * 200 * 4], 255, "{out}");
}

#[test]
fn external_style_urls_are_reserved() {
    for property in ["stroke", "mask", "clip-path", "filter", "marker-start"] {
        let page = RULE
            .replace("fill:", &format!("{property}:"))
            .replace(") red}", ")}");
        let out = output(&page, SIZE);
        assert!(!out.contains("id=\"kamin-clip-use-1\""), "{property} {out}");
    }
}

#[test]
fn no_synthetic_dimensions_on_native_use() {
    let page = r##"<svg width="200" height="100"><defs><symbol id="s"><rect width="5" height="5"/></symbol></defs><use href="#s" width="80"/><use href="#s"/></svg>"##;
    let out = output(page, SIZE);
    assert!(
        out.contains("<use href=\"#s\" width=\"80\"/>") && out.contains("<use href=\"#s\"/>"),
        "{out}"
    );
}

#[test]
fn native_use_stays_below_parser_byte_limit() {
    let notes = format!("<g data-note='{}'/>", "&".repeat(65536)).repeat(204);
    let refs = "<use href='#s'/>".repeat(9000);
    let page = format!(
        r#"<svg width="200" height="100"><defs><symbol id="s"><rect width="5" height="5"/></symbol>{notes}</defs>{refs}</svg>"#
    );
    let out = output(&page, SIZE);
    assert!(out.len() <= 64 * 1024 * 1024, "{} bytes", out.len());
    assert_ne!(pixels(&out)[3], 0);
}
