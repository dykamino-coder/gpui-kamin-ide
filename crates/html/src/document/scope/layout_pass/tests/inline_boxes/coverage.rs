//! Cross-product coverage exercises every required box through real publication.

use super::*;

#[gpui::test]
fn every_producer_class_publishes_in_each_formatting_context(cx: &mut TestAppContext) {
    let kinds = [
        (
            "inline",
            "a<span style='border:1px solid'>b<b>c</b>d</span>e",
        ),
        ("empty", "a<span style='border:1px solid'></span>b"),
        ("break", "a<br>b<wbr>c"),
        ("block", "<div>block</div>"),
        (
            "atom",
            "a<span style='display:inline-block;width:20px;height:10px'>b</span>c",
        ),
        (
            "table",
            "<table><colgroup><col></colgroup><tbody><tr><th>a<br>b</th><td>cell</td></tr></tbody></table>",
        ),
        (
            "caption",
            "<figure style='display:table'><figcaption style='display:table-caption'>caption</figcaption><div>body</div></figure>",
        ),
        (
            "replaced",
            "<video><source><track></video><input class='generated'><style>input:after{content:'x'}</style>",
        ),
        (
            "footer",
            "<ul><li style='display:inline'>Page was rendered with <a href='x'>Parsoid</a>.</li></ul>",
        ),
        (
            "footer-atom",
            "<ul><li style='display:inline-block'>Page was rendered with <a href='x'>Parsoid</a>.</li></ul>",
        ),
        (
            "mixed-list-runs",
            "<ul><li style='display:block'>Last modified</li><li style='display:inline-block'>Page was rendered with <a href='x'>Parsoid</a>.</li><li style='display:block'>Copyright</li></ul>",
        ),
        (
            "band-strut",
            "<div style='float:left;width:20px;height:10px'></div><div style='height:25px'></div>after",
        ),
        (
            "band-atoms",
            "<div style='float:left;width:20px;height:10px'></div><span style='display:inline-block;width:30px;height:15px'></span><span style='display:inline-block;width:30px;height:15px'></span>",
        ),
        ("marker", "<ul><li>item<br>end</li></ul>"),
        (
            "generated",
            "<style>.generated:before{content:'before'}.generated:after{content:'after'}</style><span class='generated'>body</span>",
        ),
        (
            "float",
            "<span style='float:left;width:20px;height:10px'>float</span>text",
        ),
        (
            "absolute",
            "<span style='position:absolute;width:20px;height:10px'>abs</span>text",
        ),
        (
            "columns",
            "<div style='columns:2;width:100px;height:30px'>one two three four five six</div>",
        ),
        (
            "flex",
            "<div style='display:flex'><span>one</span><span>two</span></div>",
        ),
        (
            "grid",
            "<div style='display:grid;grid-template-columns:1fr 1fr'><span>one</span><span>two</span></div>",
        ),
    ];
    let contexts = [
        ("flow", "<div id='subject'>", "</div>"),
        (
            "word-row",
            "<div id='subject' style='width:80px'>before ",
            " after</div>",
        ),
        (
            "table-header",
            "<table><tr><th id='subject'>",
            "</th></tr></table>",
        ),
        (
            "table-cell",
            "<table><tbody><tr><td id='subject'>",
            "</td></tr></tbody></table>",
        ),
        (
            "float",
            "<div id='subject' style='float:left;width:100px'>",
            "</div>",
        ),
        (
            "absolute",
            "<div id='subject' style='position:absolute;width:100px'>",
            "</div>",
        ),
        (
            "columns",
            "<div id='subject' style='columns:2;width:200px'>",
            "</div>",
        ),
        (
            "flex-item",
            "<div style='display:flex'><div id='subject'>",
            "</div></div>",
        ),
        (
            "grid-item",
            "<div style='display:grid'><div id='subject'>",
            "</div></div>",
        ),
    ];
    let mut failures = Vec::new();
    for (kind, contents) in kinds {
        for (context, before, after) in contexts {
            match query_result(cx, &format!("{before}{contents}{after}")) {
                Ok(rects) if !rects.is_empty() => {}
                other => failures.push(format!(
                    "{kind} in {context}: {}",
                    format!("{other:?}").chars().take(360).collect::<String>()
                )),
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
