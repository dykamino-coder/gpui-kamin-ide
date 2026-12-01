//! Живые прогоны слоя и размер их собственного хранилища для журнала why.

use super::{BoxRange, RunPainter, SceneLayer};

/// Current run storage, read from the layer rather than cumulative counters.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LayerRunUsage {
    /// Runs painted by the host.
    pub host: usize,
    /// Other runs (boxes and inline bands).
    pub boxes: usize,
    /// Bytes occupied by live host entries.
    pub host_bytes: usize,
    /// Bytes occupied by live box and band entries.
    pub box_bytes: usize,
    /// Bytes occupied by live run entries, including their embedded keys.
    pub live_bytes: usize,
    /// Bytes reserved by the run vector, including unused capacity.
    pub allocated_bytes: usize,
    /// Bytes reserved by the lazy owner and hover indexes.
    pub index_bytes: usize,
}

impl SceneLayer {
    /// Run entries and vector allocations only; excludes painted primitives.
    pub fn run_usage(&self) -> LayerRunUsage {
        let host = self
            .boxes
            .iter()
            .filter(|b| matches!(b.env.painter, RunPainter::Host(_)))
            .count();
        LayerRunUsage {
            host,
            boxes: self.boxes.len() - host,
            host_bytes: host * size_of::<BoxRange>(),
            box_bytes: (self.boxes.len() - host) * size_of::<BoxRange>(),
            live_bytes: self.boxes.len() * size_of::<BoxRange>(),
            allocated_bytes: self.boxes.capacity() * size_of::<BoxRange>(),
            index_bytes: self
                .by_owner
                .get()
                .map_or(0, |v| v.capacity() * size_of::<(u32, u32)>())
                + self
                    .hovers
                    .get()
                    .map_or(0, |v| v.capacity() * size_of::<u32>()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Scene;
    use crate::scene::layer::order_tests::{env, rect};

    #[test]
    fn usage_reads_live_entries_and_vector_capacity() {
        let mut scene = Scene::default();
        let mut boxes = Vec::with_capacity(8);
        for painter in [
            env().painter,
            RunPainter::Host([0; 6]),
            RunPainter::Host([1; 6]),
        ] {
            let mut state = env();
            state.painter = painter;
            assert!(scene.open_box(1, rect(0., 0., 10., 10.), state));
            boxes.push(scene.close_box().unwrap());
        }
        let layer = SceneLayer::finish(scene, Vec::new(), boxes);
        let usage = layer.run_usage();
        assert_eq!((usage.host, usage.boxes), (2, 1));
        assert_eq!(usage.host_bytes, 2 * size_of::<BoxRange>());
        assert_eq!(usage.box_bytes, size_of::<BoxRange>());
        assert_eq!(usage.live_bytes, 3 * size_of::<BoxRange>());
        assert_eq!(
            usage.allocated_bytes,
            layer.boxes.capacity() * size_of::<BoxRange>()
        );
    }
}
