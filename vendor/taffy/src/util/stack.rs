//! KaminIDE patch: the one place where a recursive tree phase may continue on a new stack.
//!
//! Layout, and the element phases built on it, recurse once per tree level
//! because each algorithm asks its children for their sizes in the middle of
//! its own computation. The thread stack must not bound document depth, so every
//! generic child dispatch descends through [`descend`]: while the current stack
//! has room the closure runs in place (one stack-pointer comparison); otherwise
//! it continues on a fresh heap-allocated segment that is released when the
//! closure returns. Memory therefore follows the actual depth and nothing caps it.

/// Room the code between two consecutive [`descend`] calls may use. It covers
/// the widest non-recursive work of one tree level (an unoptimized grid or
/// paragraph frame chain), not a depth.
#[cfg(feature = "std")]
const RED_ZONE: usize = 1024 * 1024;

/// Size of each additional stack segment.
#[cfg(feature = "std")]
const SEGMENT: usize = 8 * 1024 * 1024;

/// Run one level of a recursive tree phase on a stack with at least the red zone free.
#[inline(always)]
pub fn descend<R>(level: impl FnOnce() -> R) -> R {
    #[cfg(feature = "std")]
    {
        stacker::maybe_grow(RED_ZONE, SEGMENT, level)
    }
    #[cfg(not(feature = "std"))]
    {
        level()
    }
}

/// An owned value whose drop may release a whole subtree: a measure closure
/// that owns the layout of its content, which owns the next measure closure.
/// Drop glue recurses through such chains once per tree level just like a
/// phase does, so the drop of the value descends through [`descend`] as well.
pub struct Deep<T>(Option<T>);

impl<T> Deep<T> {
    /// Wrap `value`.
    #[inline(always)]
    pub fn new(value: T) -> Self {
        Self(Some(value))
    }
}

impl<T> core::ops::Deref for Deep<T> {
    type Target = T;

    #[inline(always)]
    fn deref(&self) -> &T {
        self.0.as_ref().expect("a Deep value is present until it is dropped")
    }
}

impl<T> core::ops::DerefMut for Deep<T> {
    #[inline(always)]
    fn deref_mut(&mut self) -> &mut T {
        self.0.as_mut().expect("a Deep value is present until it is dropped")
    }
}

impl<T> Drop for Deep<T> {
    fn drop(&mut self) {
        if let Some(value) = self.0.take() {
            descend(|| drop(value));
        }
    }
}

#[cfg(all(test, feature = "std"))]
mod tests {
    use super::{Deep, descend};

    /// A chain whose every link owns the next one behind a boxed closure, as
    /// a measure closure owns the layout of its content.
    struct Link(#[allow(dead_code)] Option<Deep<Box<dyn FnMut()>>>);

    #[test]
    fn deep_ownership_chains_drop_off_the_thread_stack() {
        std::thread::Builder::new()
            .stack_size(256 * 1024)
            .spawn(|| {
                let mut link = Link(None);
                for _ in 0..200_000 {
                    let inner = link;
                    link = Link(Some(Deep::new(Box::new(move || {
                        let _ = &inner;
                    }))));
                }
                drop(link);
            })
            .unwrap()
            .join()
            .unwrap();
    }

    fn nest(level: usize) -> usize {
        // A wide frame per level, as an unoptimized layout frame would have.
        let frame = core::hint::black_box([0u8; 4096]);
        if level == 0 {
            return usize::from(frame[0]);
        }
        descend(|| nest(level - 1)) + 1 + usize::from(frame[4095])
    }

    #[test]
    fn depth_does_not_consume_the_thread_stack() {
        // 64k levels of 4 KiB frames need 256 MiB; the test thread has 2 MiB.
        std::thread::Builder::new()
            .stack_size(2 * 1024 * 1024)
            .spawn(|| assert_eq!(nest(64 * 1024), 64 * 1024))
            .unwrap()
            .join()
            .unwrap();
    }
}
