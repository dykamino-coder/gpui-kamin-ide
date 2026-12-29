//! Atomic inline sizing: shrink-to-fit only for widths that depend on the block
//! (CSS 2.1 §10.3.9), and percentages resolved against the block only when
//! present (CSS 2.1 §10.5, §8.4).

use super::quads;

fn size_of(html: &str, colour: u32) -> (f32, f32) {
    quads(html, 300., 200.)
        .into_iter()
        .find(|(_, c)| c.to_rgb() == gpui::rgb(colour))
        .map(|(b, _)| (f32::from(b.size.width), f32::from(b.size.height)))
        .expect("painted atom")
}

#[test]
fn auto_width_atom_still_shrinks_to_the_containing_block() {
    // min-content 40px (one cell), max-content 80px, available 50px.
    let html = "<style>body{margin:0} i{display:inline-block;width:40px;height:10px}</style>\
                <div style='width:50px'><span style='display:inline-block;background:red'>\
                <i></i><i></i></span></div>";
    assert_eq!(size_of(html, 0xff0000).0, 50.0);
}

#[test]
fn fixed_width_atom_keeps_its_width_in_a_narrower_block() {
    let html = "<style>body{margin:0}</style><div style='width:20px'>\
                <span style='display:inline-block;width:30px;height:10px;background:blue'></span>\
                </div>";
    assert_eq!(size_of(html, 0x0000ff).0, 30.0);
}

#[test]
fn percentages_of_an_atom_resolve_against_its_block() {
    let html = "<style>body{margin:0}</style><div style='width:200px;height:100px'>\
                <span style='display:inline-block;width:10px;height:50%;\
                padding-left:10%;background:red'></span></div>";
    assert_eq!(size_of(html, 0xff0000), (30.0, 50.0));
}

#[test]
fn an_atom_without_percentages_keeps_its_own_sizes() {
    let html = "<style>body{margin:0}</style><div style='width:200px;height:100px'>\
                <span style='display:inline-block;width:10px;height:20px;\
                padding-left:4px;background:blue'></span></div>";
    assert_eq!(size_of(html, 0x0000ff), (14.0, 20.0));
}

#[test]
fn an_atom_aligned_in_its_line_takes_its_percentage_width_once() {
    for display in ["inline-block", "inline-flex", "inline-table"] {
        for align in ["baseline", "top", "middle", "bottom"] {
            for width in ["50%", "calc(50% + 0px)", "min(50%, 150px)"] {
                let html = format!(
                    "<style>body{{margin:0}}</style><div style='width:200px'>a\
                     <span style='display:{display};width:{width};height:10px;\
                     vertical-align:{align};background:red'></span></div>"
                );
                let found = size_of(&html, 0xff0000).0;
                assert_eq!(found, 100., "{display} {align} {width}");
            }
        }
    }
}

#[test]
fn margins_of_an_atom_aligned_in_its_line_move_it_once() {
    let image = "data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 \
                 width=%2220%22 height=%2210%22/%3E";
    for (align, y) in [("top", 5.), ("bottom", 45.)] {
        for (tag, style) in [
            ("span", "display:inline-block"),
            ("span", "display:inline-flex"),
            ("span", "display:inline-table"),
            ("canvas", ""),
            ("img", ""),
            ("button", "border:0;padding:0"),
        ] {
            let html = format!(
                "<style>body{{margin:0}}</style><div style='width:200px;font-size:0'>\
                 <i style='display:inline-block;width:10px;height:60px'></i>\
                 <{tag} src=\"{image}\" style='{style};width:10%;height:10px;margin:5px 5%;\
                 vertical-align:{align};background:red'></{tag}>\
                 <i style='display:inline-block;width:10px;height:10px;background:blue'></i></div>"
            );
            let found = quads(&html, 300., 200.);
            let at = |colour: u32| -> Vec<_> {
                found
                    .iter()
                    .filter(|(_, c)| c.to_rgb() == gpui::rgb(colour))
                    .map(|(b, _)| [b.origin.x, b.origin.y, b.size.width].map(f32::from))
                    .collect()
            };
            assert_eq!(at(0xff0000), vec![[20., y, 20.]], "{tag} {style} {align}");
            assert_eq!(at(0x0000ff)[0][0], 50., "{tag} {style} {align}");
        }
    }
}

#[test]
fn frame_basis_inner_space_survives_a_calculated_limit() {
    let red = |space: &str, width: usize, limit: &str| {
        let html = format!(
            "<style>body{{margin:0}}</style><div style='width:400px'>x{space}\
            <span style='display:inline-block;width:{width}px;height:10px;max-width:{limit};background:red'></span></div>"
        );
        quads(&html, 500., 80.)
            .into_iter()
            .find(|(_, c)| c.to_rgb() == gpui::rgb(0xff0000))
            .expect("painted inline block")
            .0
    };
    // Compare two percentage-dependent limits. A row measures the word
    // and space separately, while a fixed-size paragraph rounds their sum.
    let regular = red(" ", 20, "50%").origin.x;
    assert!(regular > red("", 20, "50%").origin.x);
    for (width, expected) in [(20, 20.), (250, 150.)] {
        let b = red(" ", width, "min(50%,150px)");
        assert_eq!(b.origin.x, regular);
        assert_eq!(b.size.width, gpui::px(expected));
    }
}
