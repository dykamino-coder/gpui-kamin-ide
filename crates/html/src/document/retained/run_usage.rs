//! Live document runs, collected only when the common why journal requests them.

use crate::Document;
use serde_json::{Value, json};

impl Document {
    pub(crate) fn layer_run_usage(&self) -> Value {
        let mut layers = Vec::new();
        self.reuse.visit_scene_layers(|layer| {
            let content = layer.content();
            let usage = content.run_usage();
            layers.push(json!({
                "id": content.id(), "host": usage.host, "box": usage.boxes,
                "host_bytes": usage.host_bytes, "box_bytes": usage.box_bytes,
                "live_bytes": usage.live_bytes, "allocated_bytes": usage.allocated_bytes,
                "index_bytes": usage.index_bytes,
            }));
        });
        json!(layers)
    }
}
