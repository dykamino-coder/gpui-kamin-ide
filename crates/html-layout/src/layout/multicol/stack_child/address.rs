//! Accepted copy addresses come from the fragmentainer plan, including hidden copies.

use crate::layout::options::RenderOpts;
use std::rc::Rc;

pub(super) fn fragment_address(opts: &mut RenderOpts, source: u64, part: usize, band: bool) {
    if gpui::document_layout_naming() {
        Rc::make_mut(&mut opts.frag.fragment_path).extend([source, part as u64, u64::from(band)]);
    }
}
