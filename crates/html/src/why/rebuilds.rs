//! The protocol and people's forms of the rebuild ledger
//! (`kamin_style::journal::Rebuilds`) and of the frame geometry by node, by
//! draw: what each draw did again, for which nodes and why, whether its
//! frame was built or replayed, the document's `request_layout` calls with
//! their initiators, and the rows a geometry request recorded.

use kamin_style::journal::{Draw, ROOT_PHASES, Rebuilds, Row, WORKS};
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

fn top(t: Option<((kamin_style::journal::Work, &str, &str), u64)>) -> Value {
    t.map_or(Value::Null, |((work, source, reason), nodes)| {
        json!({"work": work.name(), "source": source, "reason": reason, "nodes": nodes})
    })
}

/// The root's wall time by phase of a draw, in milliseconds (`ROOT_PHASES`).
pub fn phases_ms(phases: Option<[std::time::Duration; 6]>) -> Value {
    phases.map_or(Value::Null, |p| {
        let map: Map<String, Value> = (ROOT_PHASES.iter().zip(p))
            .map(|(name, d)| ((*name).to_owned(), json!(d.as_secs_f64() * 1000.)))
            .collect();
        Value::Object(map)
    })
}

fn draw_json(d: &Draw) -> Value {
    json!({"draw": d.draw, "built": d.built, "nodes": by_work(d.nodes),
        "records": by_work(d.records), "top": top(d.top), "cause": top(d.cause),
        "layout_calls": d.layout_calls, "miss": d.miss, "phases_ms": phases_ms(d.phases)})
}

/// `frame["rebuilds"]`: the draws since the last sample, their records and calls.
pub fn to_json(r: &Rebuilds) -> Value {
    json!({
        "nodes": by_work(r.counts.nodes),
        "records": by_work(r.counts.records),
        "top": top(r.counts.top()),
        "cause": top(r.counts.cause()),
        "draws": r.draws.iter().map(draw_json).collect::<Vec<_>>(),
        "draws_more": r.draws_more,
        "entries": r.entries.iter().map(|e| json!({
            "draw": e.draw, "work": e.work.name(), "node": e.node, "nodes": e.nodes,
            "source": e.source, "reason": e.reason, "detail": e.detail, "site": site(e.site),
        })).collect::<Vec<_>>(),
        "more": r.more,
        "layout_calls": r.layout_calls.iter().map(|c| json!({
            "draw": c.draw, "call": c.call, "initiator": c.initiator, "site": site(c.site),
        })).collect::<Vec<_>>(),
        "layout_calls_more": r.layout_calls_more,
    })
}

/// `frame["geometry"]`: the rows of a geometry request and how many were past the bound.
pub fn geometry_json((rows, more): &(Vec<Row>, u64)) -> Value {
    let rows: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({"draw": r.draw, "node": r.node, "kind": r.kind, "phase": r.phase,
                "bounds": r.bounds, "container": r.container, "scrollport": r.scrollport,
                "shift": r.shift, "wanted_shift": r.wanted_shift, "offset": r.offset,
                "max_offset": r.max_offset, "reason": r.reason})
        })
        .collect();
    json!({"rows": rows, "more": more})
}

/// A point with no negative zero (`-0.0` prints as `-0`).
fn plain([x, y]: [f32; 2]) -> [f32; 2] {
    [x + 0.0, y + 0.0]
}

/// The root scroller's offset in a replayed frame (a built frame's scroller
/// prepaint records the root as it records every scroller).
pub(crate) fn root_scroll(handle: &gpui::ScrollHandle) {
    kamin_style::journal::geometry(|| {
        let (o, m) = (handle.offset(), handle.max_offset());
        let b = handle.bounds();
        Row {
            kind: "root_scroll",
            phase: "replay",
            bounds: [b.origin.x, b.origin.y, b.size.width, b.size.height].map(f32::from),
            scrollport: Some([b.origin.x, b.origin.y, b.size.width, b.size.height].map(f32::from)),
            offset: Some(plain([-f32::from(o.x), -f32::from(o.y)])),
            max_offset: Some([f32::from(m.x), f32::from(m.y)]),
            ..Default::default()
        }
    });
}

fn field(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or("").to_owned()
}

/// The text form of one sample's ledger and geometry, draw by draw.
pub(super) fn render(s: &mut String, f: &Value) {
    let r = &f["rebuilds"];
    for d in r["draws"].as_array().into_iter().flatten() {
        let counts: Vec<String> = (WORKS.iter())
            .map(|k| format!("{k}={}", d["nodes"][*k]))
            .collect();
        let verdict = if d["built"] == true {
            "built"
        } else {
            "replayed"
        };
        let _ = write!(
            s,
            "  draw {} {verdict}: nodes {}",
            d["draw"],
            counts.join(" ")
        );
        if let Some(t) = d["top"].as_object() {
            let _ = write!(
                s,
                "; top {} {} {} ({} nodes)",
                t["work"].as_str().unwrap_or(""),
                t["source"].as_str().unwrap_or(""),
                t["reason"].as_str().unwrap_or(""),
                t["nodes"]
            );
        }
        if let Some(c) = d["cause"].as_object().filter(|_| d["cause"] != d["top"]) {
            let _ = write!(
                s,
                "; cause {} {} {} ({} nodes)",
                c["work"].as_str().unwrap_or(""),
                c["source"].as_str().unwrap_or(""),
                c["reason"].as_str().unwrap_or(""),
                c["nodes"]
            );
        }
        let _ = writeln!(s, "; request_layout x{}", d["layout_calls"]);
        if let Some(p) = d["phases_ms"].as_object() {
            let phases: Vec<String> = (ROOT_PHASES.iter())
                .map(|k| format!("{k}={:.3}", p[*k].as_f64().unwrap_or(0.)))
                .collect();
            let _ = writeln!(s, "    phases ms {}", phases.join(" "));
        }
        let draw = &d["draw"];
        for e in (r["entries"].as_array().into_iter().flatten()).filter(|e| &e["draw"] == draw) {
            let _ = writeln!(
                s,
                "    rebuild {} node {} x{} {} {} at {}: {}",
                field(e, "work"),
                e["node"],
                e["nodes"],
                field(e, "source"),
                field(e, "reason"),
                field(e, "site"),
                field(e, "detail")
            );
        }
        for c in (r["layout_calls"].as_array().into_iter().flatten()).filter(|c| &c["draw"] == draw)
        {
            let _ = writeln!(
                s,
                "    request_layout #{} at {}: {}",
                c["call"],
                field(c, "site"),
                field(c, "initiator")
            );
        }
        for g in
            (f["geometry"]["rows"].as_array().into_iter().flatten()).filter(|g| &g["draw"] == draw)
        {
            let _ = writeln!(
                s,
                "    geometry {} node {} {}: bounds {} container {} scrollport {} shift {} offset {} max {} {}",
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
    let more = (
        r["more"].as_u64(),
        r["draws_more"].as_u64(),
        r["layout_calls_more"].as_u64(),
    );
    if more != (Some(0), Some(0), Some(0)) && r.is_object() {
        let _ = writeln!(
            s,
            "  rebuild ... not kept: {} records, {} draws, {} request_layout calls",
            r["more"], r["draws_more"], r["layout_calls_more"]
        );
    }
}

#[cfg(test)]
mod tests;
