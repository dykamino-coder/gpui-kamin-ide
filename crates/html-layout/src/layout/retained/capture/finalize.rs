//! Validate final producer geometry and report the cost of collecting physical parts.

use super::*;

#[derive(Debug, Default)]
pub(super) struct Work {
    observations: usize,
    reads: usize,
    elapsed: std::time::Duration,
}

impl LayoutCapture {
    /// Runs after layout calculation/placement, including trees owned by nested adapters.
    pub fn observer(&self) -> Rc<dyn Fn(&Window)> {
        let capture: LayoutCapture = self.clone();
        Rc::new(move |window| {
            let started = kamin_style::journal::enabled().then(std::time::Instant::now);
            let mut captured: std::cell::RefMut<'_, Captured> = capture.0.borrow_mut();
            let Captured {
                trees, nodes, work, ..
            } = &mut *captured;
            let nodes: &mut HashMap<(BoxId, u32), Probe> = nodes;
            let Some(keys) = trees.get(&window.layout_tree_id()) else {
                return;
            };
            work.observations += 1;
            work.reads += keys.len();
            for key in keys {
                let Some(probe) = nodes.get_mut(key) else {
                    continue;
                };
                if probe.node.id_in(window).is_some() {
                    probe.bounds = probe.node.read(window).map(|layout| {
                        probe.version = Some(layout.space);
                        Bounds::new(
                            layout.normal.origin + layout.relative_offset,
                            layout.normal.size,
                        )
                    });
                }
            }
            if let Some(started) = started {
                work.elapsed += started.elapsed();
            }
        })
    }

    /// Seal the still-live producer tree before accepting any of its physical parts.
    pub fn seal(&self, window: &Window) -> Result<(), String> {
        for probe in self.0.borrow().nodes.values() {
            if probe.node.id_in(window).is_none() {
                continue;
            }
            let layout = probe
                .node
                .read(window)
                .ok_or("final layout output was invalidated")?;
            if probe.version != Some(layout.space)
                || probe.bounds
                    != Some(Bounds::new(
                        layout.normal.origin + layout.relative_offset,
                        layout.normal.size,
                    ))
            {
                return Err("physical layout changed after its final calculation".into());
            }
        }
        Ok(())
    }
    pub fn report(&self) {
        kamin_style::journal::note("layout-capture-work", || {
            let captured = self.0.borrow();
            format!(
                "observations={} reads={} boxes={} collector_ms={:.3}",
                captured.work.observations,
                captured.work.reads,
                captured.nodes.len(),
                captured.work.elapsed.as_secs_f64() * 1000.
            )
        });
    }
}
