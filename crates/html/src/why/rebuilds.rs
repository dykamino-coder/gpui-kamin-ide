//! The protocol and people's forms of the rebuild ledger
//! (`kamin_style::journal::Rebuilds`) and of the frame geometry by node: what a
//! frame did again, for which nodes and why, the document's `request_layout`
//! calls with their initiators, and the rows a geometry request recorded.

use kamin_style::journal::{Rebuilds, Row, WORKS};
use serde_json::{Map, Value, json};
use std::fmt::Write;

fn site(site: &std::panic::Location<'_>) -> String {
    format!("{}:{}", site.file().replace('\\', "/"), site.line())
}

fn by_work(counts: [u64; 4]) -> Value {
    let map: Map<String, Value> = (WORKS.iter().zip(counts))
        .map(|(name, n)| ((*name).to_owned(), json!(n)))
        .collect();
    Value::Object(map)
}

/// `frame["rebuilds"]`: counts by kind, the main reason, the kept records.
pub fn to_json(r: &Rebuilds) -> Value {
    let top = r.top().map(|((work, source, reason), nodes)| {
        json!({"work": work.name(), "source": source, "reason": reason, "nodes": nodes})
    });
    json!({
        "nodes": by_work(r.nodes),
        "records": by_work(r.records),
        "top": top,
        "entries": r.entries.iter().map(|e| json!({
            "work": e.work.name(), "node": e.node, "nodes": e.nodes, "source": e.source,
            "reason": e.reason, "detail": e.detail, "site": site(e.site),
        })).collect::<Vec<_>>(),
        "more": r.more,
        "layout_calls": r.layout_calls.iter().map(|c| json!({
            "call": c.call, "initiator": c.initiator, "site": site(c.site),
        })).collect::<Vec<_>>(),
        "layout_calls_more": r.layout_calls_more,
    })
}

/// `frame["geometry"]`: the rows of a geometry request and how many were past the bound.
pub fn geometry_json((rows, more): &(Vec<Row>, u64)) -> Value {
    let rows: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({"node": r.node, "kind": r.kind, "phase": r.phase, "bounds": r.bounds,
                "container": r.container, "scrollport": r.scrollport, "shift": r.shift,
                "wanted_shift": r.wanted_shift, "offset": r.offset, "max_offset": r.max_offset,
                "reason": r.reason})
        })
        .collect();
    json!({"rows": rows, "more": more})
}

/// The root scroller's offset in a painted frame, replayed ones included
/// (a replay runs no scroller prepaint).
pub(crate) fn root_scroll(handle: &gpui::ScrollHandle) {
    kamin_style::journal::geometry(|| {
        let (o, m) = (handle.offset(), handle.max_offset());
        Row {
            kind: "root_scroll",
            phase: "paint",
            offset: Some([-f32::from(o.x), -f32::from(o.y)]),
            max_offset: Some([f32::from(m.x), f32::from(m.y)]),
            ..Default::default()
        }
    });
}

/// The text form of one frame's ledger and geometry.
pub(super) fn render(s: &mut String, f: &Value) {
    let r = &f["rebuilds"];
    // A frame that did nothing again (a replay) prints no ledger line.
    if let Some(nodes) = (r["nodes"].as_object()).filter(|n| n.values().any(|v| v != 0)) {
        let counts: Vec<String> = (WORKS.iter())
            .map(|k| format!("{k}={}", nodes.get(*k).unwrap_or(&json!(0))))
            .collect();
        let _ = write!(s, "  rebuild nodes {}", counts.join(" "));
        match r["top"].as_object() {
            Some(t) => {
                let _ = writeln!(
                    s,
                    "; top {} {} {} ({} nodes)",
                    t["work"].as_str().unwrap_or(""),
                    t["source"].as_str().unwrap_or(""),
                    t["reason"].as_str().unwrap_or(""),
                    t["nodes"]
                );
            }
            None => s.push('\n'),
        }
    }
    let field = |v: &Value, k: &str| v[k].as_str().unwrap_or("").to_owned();
    for e in r["entries"].as_array().into_iter().flatten() {
        let _ = writeln!(
            s,
            "  rebuild {} node {} x{} {} {} at {}: {}",
            field(e, "work"),
            e["node"],
            e["nodes"],
            field(e, "source"),
            field(e, "reason"),
            field(e, "site"),
            field(e, "detail")
        );
    }
    if r["more"].as_u64().unwrap_or(0) > 0 {
        let _ = writeln!(s, "  rebuild ... {} more not kept", r["more"]);
    }
    for c in r["layout_calls"].as_array().into_iter().flatten() {
        let _ = writeln!(
            s,
            "  request_layout #{} at {}: {}",
            c["call"],
            field(c, "site"),
            field(c, "initiator")
        );
    }
    for g in f["geometry"]["rows"].as_array().into_iter().flatten() {
        let _ = writeln!(
            s,
            "  geometry {} node {} {}: bounds {} container {} scrollport {} shift {} offset {} max {} {}",
            field(g, "kind"),
            g["node"],
            field(g, "phase"),
            g["bounds"],
            g["container"],
            g["scrollport"],
            g["shift"],
            g["offset"],
            g["max_offset"],
            field(g, "reason")
        );
    }
}

#[cfg(test)]
mod tests {
    use kamin_style::journal::{self, Work};

    #[test]
    fn the_ledger_and_geometry_have_their_protocol_form() {
        let (_one, _reader) = crate::why::test_reader();
        journal::take_rebuilds();
        let geometry = journal::request_geometry();
        {
            let _hover = journal::source("state:hover");
            journal::rebuild(Work::Paint, 12, 1, "inh.text_ink", || "<a>".into());
        }
        journal::layout_call(1);
        journal::geometry(|| journal::Row {
            node: 4,
            kind: "sticky",
            phase: "prepaint",
            bounds: [0., 10., 100., 20.],
            shift: Some([0., 30.]),
            reason: "applied",
            ..Default::default()
        });
        let mut f = serde_json::json!({});
        f["rebuilds"] = super::to_json(&journal::take_rebuilds());
        f["geometry"] = super::geometry_json(&journal::take_geometry());
        drop(geometry);
        let r = &f["rebuilds"];
        assert_eq!(r["nodes"]["paint"], 1);
        assert_eq!(r["top"]["reason"], "inh.text_ink");
        assert_eq!(r["entries"][0]["source"], "state:hover");
        assert!(
            r["entries"][0]["site"]
                .as_str()
                .unwrap()
                .contains("why/rebuilds.rs:")
        );
        assert_eq!(r["layout_calls"][0]["initiator"], "draw");
        assert_eq!(
            f["geometry"]["rows"][0]["shift"],
            serde_json::json!([0., 30.])
        );
        let mut text = String::new();
        super::render(&mut text, &f);
        assert!(text.contains("rebuild nodes style=0 layout=0 build=0 paint=1; top paint state:hover inh.text_ink (1 nodes)"), "{text}");
        assert!(text.contains("request_layout #1 at "), "{text}");
        assert!(text.contains("why/rebuilds.rs:"), "{text}");
        assert!(text.contains("geometry sticky node 4 prepaint"), "{text}");
    }
}
