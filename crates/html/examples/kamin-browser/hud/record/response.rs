//! Serialize an admitted action with its explicit input and frame evidence.

use super::join::Pending;
use super::{Recorder, merge, ms, sample::Row};
use kamin_html::why::{RebuildDraw as Draw, draw_phases_ms};
use serde_json::{Value, json};

impl Recorder {
    pub(super) fn action_line(
        &self,
        p: Pending,
        frame: Option<&(Row, Vec<&Draw>)>,
        missing: Option<&str>,
    ) -> Value {
        // The OS time counts only for an action inside an input dispatch,
        // and is never after the dispatch began (its clock is coarser).
        let dispatch = p.dispatch.or(p.input.map(|i| i.start));
        let os = p.os.zip(dispatch).map(|(os, start)| os.min(start));
        let began = os.or(dispatch).unwrap_or(p.at);
        let mut line = json!({"t": self.ms(began), "kind": "action"});
        merge(&mut line, p.line);
        line["draw"] = json!(p.draw);
        // String encoding retains the full monotonic dispatch timestamp without
        // millisecond rounding collisions; derived hover and move share it.
        line["dispatch_id"] = dispatch.map_or(Value::Null, |start| json!(self.timestamp_id(start)));
        line["input"] = p.input.map_or(Value::Null, |i| {
            json!({"os_t": os.map(|os| self.ms(os)), "start_t": self.ms(i.start),
                "end_t": self.ms(i.end), "invalidated": i.invalidated})
        });
        line["response"] = frame.map_or(Value::Null, |(row, own)| {
            let handled = p.input.map_or(p.at, |i| i.end);
            let draw = own.iter().find(|d| d.draw == p.draw);
            json!({"frame_t": self.ms(row.end),
                "presentation_source": "gpui_platform_render_return",
                "presentation_status": "unconfirmed", "renderer_success": null,
                "input_delay_ms": (os.zip(p.input)).map(|(os, i)| ms(i.start - os)),
                "handling_ms": p.input.map(|i| ms(i.end - i.start)),
                "presentation_delay_ms": ms(row.end.saturating_duration_since(handled)),
                "total_ms": ms(row.end.saturating_duration_since(began)),
                "draw_ms": ms(row.draw_end - row.draw_start),
                "present_ms": ms(row.end - row.present_start),
                "phases_from_t": draw.and_then(|d| self.phases_from_t(&[d])),
                "phases_ms": draw_phases_ms(draw.and_then(|d| d.phases))})
        });
        line["no_response"] = json!(missing);
        line
    }
}
