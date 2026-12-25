//! Record of the atom refits of one prepaint for the tests of `kamin-html`
//! (`text/paragraph/atom_fit/check_tests.rs` there): prepaint lays the real
//! atoms out at the widths their copies were measured at, and no copy
//! outlives the prepaint of its paragraph.

use super::Fitted;
use gpui::App;

/// Per prepainted paragraph: what its atom copies gave at the prepaint width,
/// what the real atoms gave, and the copies left after the prepaint. Kept in
/// the test's own application.
#[derive(Default)]
#[test_pub]
pub(crate) struct Refits(pub Vec<(Fitted, Fitted, usize)>);

impl gpui::Global for Refits {}

/// Whether the running test installed the record (`Refits`): builds that only
/// carry the test support (the examples of `kamin-html`) neither measure nor keep.
pub(super) fn observed(cx: &App) -> bool {
    cx.has_global::<Refits>()
}

pub(super) fn record(copied: Fitted, real: Fitted, copies_left: usize, cx: &mut App) {
    let refits = cx.global_mut::<Refits>();
    refits.0.push((copied, real, copies_left));
}
