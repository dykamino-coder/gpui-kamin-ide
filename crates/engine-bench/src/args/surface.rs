//! Capture surface selection.

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Surface {
    Offscreen,
    Window,
}

#[cfg(windows)]
impl Surface {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Offscreen => "offscreen",
            Self::Window => "window",
        }
    }
}
