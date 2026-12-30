//! What the machine had left while the window worked, beside the CPU time of
//! the program in `[why]`. A window that waits looks the same in the journal
//! whether the processor is full, the memory is at its limit or the pages of
//! the program were taken away; these numbers tell them apart.

/// One reading. Times and faults are totals since the start of the system or
/// of the program, the rest is the state of this moment.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Machine {
    /// Time of all processors, in 100 ns units: all of it and the idle part.
    total: u64,
    idle: u64,
    committed_mb: u64,
    commit_limit_mb: u64,
    free_ram_mb: u64,
    /// Page faults of the program, those served from memory included.
    faults: u32,
    resident_mb: u64,
}

impl Machine {
    /// The state now and what happened since the reading `last`.
    pub(super) fn since(self, last: Option<Self>) -> String {
        let busy = last.and_then(|last| {
            let total = self.total.checked_sub(last.total).filter(|&t| t > 0)?;
            let idle = self.idle.saturating_sub(last.idle).min(total);
            Some((total - idle) * 100 / total)
        });
        // The counter of the system is 32 bits wide and wraps.
        let faults = last.map(|last| self.faults.wrapping_sub(last.faults));
        format!(
            "machine_cpu_pct={busy:?} commit_mb={}/{} free_ram_mb={} faults={faults:?} resident_mb={}",
            self.committed_mb, self.commit_limit_mb, self.free_ram_mb, self.resident_mb
        )
    }
}

#[cfg(windows)]
pub(super) fn read() -> Option<Machine> {
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::ProcessStatus::{
        GetPerformanceInfo, GetProcessMemoryInfo, PERFORMANCE_INFORMATION, PROCESS_MEMORY_COUNTERS,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, GetSystemTimes};
    const MB: u64 = 1024 * 1024;
    let mut idle = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    let mut system = PERFORMANCE_INFORMATION::default();
    let mut own = PROCESS_MEMORY_COUNTERS::default();
    let (system_size, own_size) = (size_of_val(&system) as u32, size_of_val(&own) as u32);
    unsafe {
        GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)).ok()?;
        GetPerformanceInfo(&mut system, system_size).ok()?;
        GetProcessMemoryInfo(GetCurrentProcess(), &mut own, own_size).ok()?;
    }
    let ticks =
        |time: FILETIME| (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    let pages = |count: usize| count as u64 * system.PageSize as u64 / MB;
    Some(Machine {
        // The kernel time of the system includes its idle time.
        total: ticks(kernel) + ticks(user),
        idle: ticks(idle),
        committed_mb: pages(system.CommitTotal),
        commit_limit_mb: pages(system.CommitLimit),
        free_ram_mb: pages(system.PhysicalAvailable),
        faults: own.PageFaultCount,
        resident_mb: own.WorkingSetSize as u64 / MB,
    })
}
#[cfg(not(windows))]
pub(super) fn read() -> Option<Machine> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reading_tells_what_happened_since_the_last_one() {
        let last = Machine {
            total: 1_000,
            idle: 900,
            faults: u32::MAX,
            ..Machine::default()
        };
        let now = Machine {
            total: 2_000,
            idle: 1_150,
            committed_mb: 131_000,
            commit_limit_mb: 144_000,
            free_ram_mb: 5_000,
            faults: 9,
            resident_mb: 210,
        };
        assert_eq!(
            now.since(Some(last)),
            "machine_cpu_pct=Some(75) commit_mb=131000/144000 free_ram_mb=5000 faults=Some(10) resident_mb=210"
        );
        let first = now.since(None);
        assert!(first.starts_with("machine_cpu_pct=None "), "{first}");
    }

    #[cfg(windows)]
    #[test]
    fn the_system_answers_with_plausible_numbers() {
        let now = read().expect("the system answers");
        assert!(now.idle <= now.total);
        assert!(now.committed_mb > 0 && now.committed_mb <= now.commit_limit_mb);
        assert!(now.free_ram_mb > 0 && now.resident_mb > 0 && now.faults > 0);
    }
}
