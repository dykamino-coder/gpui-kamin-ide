//! How many visited Zen documents can stay alive. Use physical capacity
//! once per workspace so a build starting in the background cannot flush
//! the pages just as the reader turns back.

pub(super) enum Budget {
    Small,
    Regular,
}

impl Default for Budget {
    fn default() -> Self {
        Self::from_bytes(physical_bytes())
    }
}

impl Budget {
    fn from_bytes(bytes: u64) -> Self {
        // 24 renderers cost about 600 MiB. Allow for reserved memory on
        // a 12 GiB machine. When capacity is unknown use the smaller cache.
        if bytes >= 11 << 30 {
            Self::Regular
        } else {
            Self::Small
        }
    }

    pub(super) fn behind(&self, visible: usize) -> usize {
        match self {
            Self::Small => 3,
            Self::Regular => self.workspace().saturating_sub(visible),
        }
    }

    pub(super) fn workspace(&self) -> usize {
        match self {
            Self::Small => 10,
            Self::Regular => 24,
        }
    }
}

#[cfg(windows)]
fn physical_bytes() -> u64 {
    use windows::Win32::System::ProcessStatus::{GetPerformanceInfo, PERFORMANCE_INFORMATION};

    let mut info = PERFORMANCE_INFORMATION::default();
    let size = std::mem::size_of_val(&info) as u32;
    // SAFETY: the output buffer is writable and matches the size passed.
    if unsafe { GetPerformanceInfo(&mut info, size) }.is_err() {
        return 0;
    }
    info.PhysicalTotal as u64 * info.PageSize as u64
}

#[cfg(not(windows))]
fn physical_bytes() -> u64 {
    0
}

#[test]
fn a_small_or_unknown_machine_keeps_the_smaller_cache() {
    for bytes in [0, 8 << 30] {
        assert_eq!(Budget::from_bytes(bytes).behind(12), 3);
        assert_eq!(Budget::from_bytes(bytes).workspace(), 10);
    }
    let regular = Budget::from_bytes(16 << 30);
    assert_eq!(regular.behind(12), 12);
    assert_eq!(regular.behind(27), 0);
    assert_eq!(regular.workspace(), 24);
}
