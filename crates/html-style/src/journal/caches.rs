//! Cache work and process-wide cache ownership.

/// Count a hit of `cache`.
#[inline]
pub fn cache_hit(cache: &'static str) {
    if super::enabled() && super::kept_here() {
        super::with(|j| j.caches.entry(cache).or_default().hits += 1);
    }
}

/// Count a miss of `cache` for `reason`, made at the caller.
#[track_caller]
#[inline]
pub fn cache_miss(cache: &'static str, reason: &'static str, detail: impl FnOnce() -> String) {
    if super::enabled() && super::kept_here() {
        let site = std::panic::Location::caller();
        let detail = detail();
        super::with(|j| {
            let stats = j.caches.entry(cache).or_default();
            let count = stats.misses.entry(reason).or_default();
            *count += 1;
            if *count as usize <= super::EXAMPLES {
                stats.examples.push(super::Cause {
                    code: reason,
                    detail,
                    site,
                });
            }
        });
    }
}

/// Bytes the process-wide caches hold now, by cache name (memory owners
/// outside any document; kept whether or not the journal records).
pub fn caches_held() -> Vec<(&'static str, usize)> {
    crate::cache::held().collect()
}
