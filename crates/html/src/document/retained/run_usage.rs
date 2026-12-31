//! Live document runs, collected only when the common why journal requests them.

use crate::Document;
use serde_json::{Value, json};

impl Document {
    pub(crate) fn layer_run_usage(&self) -> Value {
        let layers = self.reuse.scene_layer().map(|layer| {
            let content = layer.content();
            let usage = content.run_usage();
            json!({
                "id": content.id(), "host": usage.host, "box": usage.boxes,
                "host_bytes": usage.host_bytes, "box_bytes": usage.box_bytes,
                "live_bytes": usage.live_bytes, "allocated_bytes": usage.allocated_bytes,
                "index_bytes": usage.index_bytes,
            })
        });
        json!(Vec::from_iter(layers))
    }
}
