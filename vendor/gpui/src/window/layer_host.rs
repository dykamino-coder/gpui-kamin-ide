//! KaminIDE patch: runs of paint the host draws itself in a scene layer,
//! keyed by its own data (`HostRun`), and their recording again.
//!
//! A host whose paint of an owner is no box and no band piece (the text
//! decorations a paragraph paints over a visual run of a line) marks each
//! such paint as a run of that owner, an empty run where it paints nothing,
//! so a later change of only that paint is drawn again into those runs from
//! the host's key and the run's bounds, in the order of the line's stacking
//! layer, with every other command of the layer kept (Blink repaints the
//! display items of one client, `paint_controller.cc:228`).

use super::*;
use crate::scene::{HostRun, LayerHandle, LayerPainter, RunPainter};

impl Window {
    /// Paint `f` as a run of `owner` keyed `key` with `bounds`, when a scene
    /// layer is recorded and the scene keeps runs here; otherwise `f` paints
    /// as before and the owner has no host run here (`unhold_run`), so it is not
    /// recorded again. The hover of the next box run is left to that box.
    pub fn with_host_run<R>(
        &mut self,
        owner: u32,
        bounds: Bounds<Pixels>,
        key: HostRun,
        f: impl FnOnce(&mut Self) -> R,
    ) -> R {
        let hover = self.run_hover.take();
        let out = self.with_run(owner, bounds, RunPainter::Host(key), f);
        self.run_hover = hover;
        out
    }

    /// Paint the host runs of `owner` in `layer` whose key `keep` takes again
    /// with `paint` (given the run's bounds and key, in the paint state of
    /// its recording) and replace them with the new commands. `None`, with
    /// the layer as it was for the runs not yet replaced, when a run of the
    /// owner is no replaceable host run (`LayerHandle::holds_host`);
    /// `Some(moved)` as `Window::rerecord_layer_box`.
    pub fn rerecord_layer_host_runs(
        &mut self,
        layer: &LayerHandle,
        owner: u32,
        cx: &mut App,
        keep: impl Fn(&HostRun) -> bool,
        mut paint: impl FnMut(&mut Self, &mut App, Bounds<Pixels>, HostRun),
    ) -> Option<bool> {
        let keep = |env: &crate::scene::BoxEnv| matches!(env.painter, RunPainter::Host(key) if keep(&key));
        self.rerecord_runs_where(layer, owner, cx, LayerPainter::Host, keep, |window, cx, env| {
            if let RunPainter::Host(key) = env.painter {
                paint(window, cx, env.bounds, key);
            }
        })
    }
}

impl LayerHandle {
    /// Every run of `owner` in this layer is a host run the host can record
    /// again (`Window::rerecord_layer_host_runs`).
    pub fn holds_host(&self, owner: u32) -> bool {
        self.accepts(owner, LayerPainter::Host)
    }

    /// The keys of the host runs of `owner` in this layer, in paint order.
    pub fn host_keys(&self, owner: u32) -> Vec<HostRun> {
        let content = self.0.content.borrow();
        content
            .runs_for(owner, LayerPainter::Host)
            .filter_map(|at| match content.boxes[at].env.painter {
                RunPainter::Host(key) => Some(key),
                _ => None,
            })
            .collect()
    }
}
