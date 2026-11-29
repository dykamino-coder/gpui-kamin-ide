//! Resource revisions are inputs of a frame, shared by its document step and draw.

use std::cell::Cell;

#[derive(Default)]
pub(super) struct FrameResources {
    sampled: Cell<Option<(gpui::AnyWindowHandle, u64, bool)>>,
}

impl FrameResources {
    pub(super) fn unchanged(&self, window: &gpui::Window, read: impl FnOnce() -> bool) -> bool {
        let key = (window.window_handle(), window.frame_serial());
        if let Some((handle, serial, unchanged)) = self.sampled.get()
            && (handle, serial) == key
        {
            return unchanged;
        }
        let unchanged = read();
        self.sampled.set(Some((key.0, key.1, unchanged)));
        unchanged
    }
}

impl super::Slot {
    pub(super) fn resources_unchanged(
        &self,
        state: &super::DocState,
        window: &gpui::Window,
    ) -> bool {
        self.resources
            .unchanged(window, || state.values.resources_unchanged())
    }
}

#[cfg(test)]
mod tests {
    use super::FrameResources;

    #[gpui::test]
    fn revisions_are_read_once_per_frame_and_checked_again_in_the_next(
        cx: &mut gpui::TestAppContext,
    ) {
        let (_, cx) = cx.add_window_view(|_, _| gpui::EmptyView);
        let resources = FrameResources::default();
        let reads = std::cell::Cell::new(0);
        cx.update(|window, _| {
            for _ in 0..3 {
                assert!(resources.unchanged(window, || {
                    reads.set(reads.get() + 1);
                    true
                }));
            }
        });
        assert_eq!(reads.get(), 1);
        cx.update(|window, cx| {
            window.refresh();
            window.draw(cx).clear(cx);
            assert!(!resources.unchanged(window, || {
                reads.set(reads.get() + 1);
                false
            }));
            assert!(!resources.unchanged(window, || panic!("resampled the frame")));
        });
        assert_eq!(reads.get(), 2);
    }
}
