//! Exact document fragment names, with the original frame naming kept for 1a callers.

mod exact;
mod legacy;
pub use exact::LayoutFragmentIdentity;
pub(crate) use exact::Names;

#[derive(Clone, Copy)]
pub(crate) enum Phase { Request = 1, Prepaint = 2, Paint = 3 }

pub(crate) enum FrameNames { Legacy(legacy::FrameNames), Exact(exact::FrameNames) }
pub(crate) fn begin_frame() -> FrameNames { FrameNames::Legacy(legacy::begin_frame()) }
pub(crate) fn begin_document(names: std::rc::Rc<std::cell::RefCell<Names>>) -> FrameNames {
    FrameNames::Exact(exact::begin(names))
}
pub fn document_layout_naming() -> bool { exact::on() }
pub(crate) fn on() -> bool { exact::on() || legacy::on() }
pub(crate) fn element() -> u64 {
    if exact::on() { exact::element() } else { legacy::element() }
}
pub(crate) fn named(origin: u64) -> u64 {
    if exact::on() { exact::named(origin) } else { legacy::named(origin) }
}
pub(crate) fn request() -> u64 {
    if exact::on() { exact::request() } else { legacy::request() }
}
pub(crate) enum Entered { Legacy(legacy::Entered), Exact(exact::Entered) }
#[must_use = "the scope is left when this is dropped"]
pub struct LayoutIdentity(#[allow(dead_code)] Option<Entered>);

/// Name a permanent box's accepted fragment. Rebuilds use the same number.
/// The caller, rather than probe or build order, supplies the fragment number.
pub fn enter_layout_fragment(owner: u64, fragment: u32) -> LayoutIdentity {
    if exact::on() {
        LayoutIdentity(Some(Entered::Exact(exact::fragment(owner, fragment))))
    } else {
        LayoutIdentity(None)
    }
}
/// Resolve the accepted fragmentainer address by full equality, never a path hash.
/// Probe scopes use a separate namespace and allocate no accepted fragment number.
pub fn enter_layout_fragment_path(owner: u64, path: &[u64]) -> (LayoutIdentity, u32) {
    if !exact::on() { return (LayoutIdentity(None), 0); }
    let number = exact::fragment_number(owner, path);
    (enter_layout_fragment(owner, number), number)
}
pub fn enter_layout_identity(key: u64) -> LayoutIdentity {
    if exact::on() {
        LayoutIdentity(Some(Entered::Exact(exact::host(key))))
    } else {
        LayoutIdentity(legacy::on().then(|| Entered::Legacy(legacy::host(key))))
    }
}
pub fn with_layout_identity<R>(key: u64, f: impl FnOnce() -> R) -> R {
    let _scope = enter_layout_identity(key);
    f()
}
pub fn solved_layout_measure() -> bool {
    if exact::on() { exact::measuring() } else { legacy::solved_layout_measure() }
}
pub(crate) fn enter_phase(element: u64, phase: Phase) -> Option<Entered> {
    if exact::on() { exact::phase(element, phase).map(Entered::Exact) }
    else { legacy::enter_phase(element, phase).map(Entered::Legacy) }
}
pub(crate) fn enter_measure() -> Option<Entered> {
    if exact::on() { Some(Entered::Exact(exact::measure())) }
    else { legacy::enter_measure().map(Entered::Legacy) }
}
pub(crate) use legacy::mix;
#[cfg(test)]
pub(crate) fn entered_len() -> usize {
    if exact::on() { exact::entered_len() } else { legacy::entered_len() }
}

#[cfg(test)]
mod tests;
