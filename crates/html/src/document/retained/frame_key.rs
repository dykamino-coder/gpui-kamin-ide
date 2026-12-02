//! The host options a retained frame depends on (`FrameKey`).

/// The host options the frame depends on. The other fields of `RenderOpts`
/// are closed to the host; the options of a frame already begun
/// (`frame_opts`) are not kept.
#[derive(Clone, PartialEq)]
pub(in crate::document) struct FrameKey {
    pub(super) viewport: (f32, f32),
    pub(super) text: gpui::TextStyle,
    pub(super) normal_line_height: f32,
    pub(super) freeze_scrollbars: bool,
}

impl FrameKey {
    pub(super) fn of(opts: &crate::RenderOpts) -> Option<Self> {
        opts.cx.contracts.document_root.is_none().then(|| Self {
            viewport: opts.viewport,
            text: opts.text.clone(),
            normal_line_height: opts.normal_line_height,
            freeze_scrollbars: opts.cx.deferred.freeze_scrollbars,
        })
    }
}
