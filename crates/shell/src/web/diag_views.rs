//! Bounded per-view state, frame/post age and changed/once-a-minute snapshots.

use std::collections::BTreeMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

#[derive(Default, Clone)]
struct View {
    frame: Option<Instant>,
    post: Option<Instant>,
    alive: bool,
    html: bool,
    tries: u32,
    resolving: Option<Instant>,
}
#[derive(Default)]
struct State {
    views: BTreeMap<String, View>,
    sampled: Option<Instant>,
    last: String,
    emitted: Option<Instant>,
}
static STATE: LazyLock<Mutex<State>> = LazyLock::new(|| Mutex::new(State::default()));

fn update(id: &str, apply: impl FnOnce(&mut View)) {
    if let Ok(mut state) = STATE.lock() {
        if !state.views.contains_key(id) && state.views.len() >= 64 {
            return;
        }
        apply(state.views.entry(id.to_string()).or_default());
    }
}
pub(super) fn frame(id: &str) {
    update(id, |view| view.frame = Some(Instant::now()));
}
pub(super) fn post(id: &str) {
    update(id, |view| view.post = Some(Instant::now()));
}
pub(crate) fn sample_ui(
    alive: &std::collections::HashSet<String>,
    tries: &std::collections::HashMap<String, u32>,
    started: &std::collections::HashMap<String, Instant>,
) {
    let now = Instant::now();
    let Ok(mut state) = STATE.lock() else { return };
    if state
        .sampled
        .is_some_and(|last| now.duration_since(last) < Duration::from_secs(1))
    {
        return;
    }
    state.sampled = Some(now);
    drop(state);
    let ids = super::browsers::ids();
    let html = ids
        .iter()
        .map(|id| (id.clone(), crate::host::webview_documents::has_html(id)))
        .collect::<BTreeMap<_, _>>();
    let Ok(mut state) = STATE.lock() else { return };
    state.views.retain(|id, _| ids.contains(id));
    for id in ids.into_iter().take(64) {
        let view = state.views.entry(id.clone()).or_default();
        let owner = crate::host::webview_owner::key(&id);
        view.alive = alive.contains(&owner);
        view.html = html.get(&id).copied().unwrap_or(false);
        view.tries = tries.get(&owner).copied().unwrap_or(0);
        view.resolving = started.get(&owner).copied();
    }
}
pub(super) fn report(now: Instant) {
    let visible = super::visibility::visible_set();
    let live = super::browsers::ids();
    let Ok(mut state) = STATE.lock() else { return };
    state.views.retain(|id, _| live.contains(id));
    let views = state.views.clone();
    drop(state);
    let status = views
        .iter()
        .map(|(id, v)| {
            format!(
                "{id:?}: visible={} alive={} html={} resolve_tries={}",
                visible.contains(id),
                v.alive,
                v.html,
                v.tries
            )
        })
        .collect::<Vec<_>>()
        .join("; ");
    let Ok(mut state) = STATE.lock() else { return };
    if status == state.last
        && state
            .emitted
            .is_some_and(|at| now.duration_since(at) < Duration::from_secs(60))
    {
        return;
    }
    state.last = status.clone();
    state.emitted = Some(now);
    drop(state);
    let ages = views
        .iter()
        .map(|(id, v)| {
            format!(
                "{id:?}: frame_ago_ms={:?} post_ago_ms={:?} resolve_elapsed_ms={:?}",
                v.frame
                    .map(|at| now.saturating_duration_since(at).as_millis()),
                v.post
                    .map(|at| now.saturating_duration_since(at).as_millis()),
                v.resolving
                    .map(|at| now.saturating_duration_since(at).as_millis())
            )
        })
        .collect::<Vec<_>>()
        .join("; ");
    super::diag_sink::emit_line(format!("[views] {status}; ages: {ages}"));
}
