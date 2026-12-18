//! Table tracks produce row and group border boxes without paint probes.

use super::*;

#[gpui::test]
fn table_track_owners_publish_physical_fragments(cx: &mut TestAppContext) {
    let mut first_cell = None;
    for subject in ["td", "tbody", "tr", "colgroup", "col"] {
        let attr = |tag| if tag == subject { " id='subject'" } else { "" };
        let contents = format!(
            "<table style='border-collapse:collapse;width:120px;table-layout:fixed'><colgroup{}><col{}></colgroup><tbody{}><tr{}><td{} style='padding:0;height:20px'>a</td></tr><tr><td style='padding:0;height:30px'>b</td></tr></tbody></table>",
            attr("colgroup"),
            attr("col"),
            attr("tbody"),
            attr("tr"),
            attr("td"),
        );
        let rects = query(cx, &contents);
        assert_eq!(rects.len(), 1, "{subject}");
        let first = *first_cell.get_or_insert(rects[0]);
        assert_eq!(rects[0].origin, first.origin, "{subject}");
        assert_eq!(rects[0].size.width, px(120.), "{subject}");
        assert_eq!(
            rects[0].size.height,
            px(if matches!(subject, "td" | "tr") {
                20.
            } else {
                50.
            }),
            "{subject}"
        );
    }
}
