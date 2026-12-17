//! One pending status refresh per shell event channel. The deadline belongs to
//! the first notification, so a continuous registry stream cannot postpone it.
use crate::events::ShellEvent;
use smol::channel::Sender;
use std::sync::Mutex;

static PENDING: Mutex<Vec<Sender<ShellEvent>>> = Mutex::new(Vec::new());

pub(super) struct PendingRefresh(Sender<ShellEvent>);

impl PendingRefresh {
    pub(super) fn claim(tx: &Sender<ShellEvent>) -> Option<Self> {
        let mut pending = PENDING.lock().unwrap();
        if tx.is_closed() || pending.iter().any(|other| other.same_channel(tx)) {
            return None;
        }
        pending.push(tx.clone());
        Some(Self(tx.clone()))
    }

    /// Release before the first RPC. An update arriving during a snapshot
    /// must schedule another read, even if this host stalls.
    pub(super) fn wait(self) {
        std::thread::sleep(std::time::Duration::from_millis(300));
    }
}

impl Drop for PendingRefresh {
    fn drop(&mut self) {
        PENDING
            .lock()
            .unwrap()
            .retain(|tx| !tx.same_channel(&self.0));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_bursts_share_one_pending_refresh_until_the_snapshot_starts() {
        let (tx, _rx) = smol::channel::unbounded();
        let first = PendingRefresh::claim(&tx).unwrap();
        for _ in 0..100 {
            assert!(PendingRefresh::claim(&tx.clone()).is_none());
        }
        drop(first);
        assert!(PendingRefresh::claim(&tx).is_some());
    }

    #[test]
    fn independent_shells_do_not_block_one_another_or_keep_closed_channels_alive() {
        let (a, _rx) = smol::channel::unbounded();
        let (b, rx) = smol::channel::unbounded();
        let _first = PendingRefresh::claim(&a).unwrap();
        let other = PendingRefresh::claim(&b).unwrap();
        drop(other);
        drop(rx);
        assert!(PendingRefresh::claim(&b).is_none());
        assert!(PendingRefresh::claim(&a).is_none());
    }
}
