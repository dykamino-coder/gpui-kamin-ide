//! kamin-sidecar — супервизор kamin-host (порт src-tauri/sidecar.rs, 1:1 логика).
//! Спавнит node-хост (stdio NDJSON), парсит kamin-host:ready → {wsPort,wsToken},
//! Job Object (KILL_ON_JOB_CLOSE, хост присоединяется до старта), срок READY,
//! рестарт-супервизор с бюджетом неустойчивых запусков и видимой фазой.
//! Tauri-обвязка заменена колбэком on_endpoint (шелл эмитит своё событие).

mod budget;
mod child;
mod job;
mod ready;
mod spawn;
mod stop;

pub use ready::HostEndpoint;
pub use spawn::{HostConfig, HostMode};
pub use stop::{Leaving, Stopped};

use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use budget::{Decision, RestartBudget, RunSummary};

const RESTART_DELAY: Duration = Duration::from_secs(1);

/// Where the supervisor is, and why it last restarted or stopped the host.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum HostPhase {
    #[default]
    Starting,
    Ready,
    /// The last run ended; `failures` unhealthy runs in a row so far.
    Restarting {
        failures: u32,
        reason: String,
    },
    /// The supervisor gave up: the host stays down until the app restarts.
    Stopped {
        reason: String,
    },
}

/// Последний известный endpoint (None до первого ready). Меняется на каждый
/// (ре)спавн: порт эфемерный, токен свежий.
#[derive(Default, Clone)]
pub struct HostState {
    #[cfg(windows)]
    profile: Option<&'static std::fs::File>,
    endpoint: Arc<Mutex<Option<HostEndpoint>>>,
    phase: Arc<Mutex<HostPhase>>,
    stdin: Arc<Mutex<stop::HostStdin>>,
    ended: Arc<Condvar>,
}

impl HostState {
    /// Keep the shell's writer handle alive until the host itself has exited.
    #[cfg(windows)]
    pub fn hold_profile(&mut self, file: &'static std::fs::File) {
        self.profile = Some(file);
    }

    pub fn set(&self, endpoint: HostEndpoint) {
        *self.endpoint.lock().unwrap() = Some(endpoint);
    }

    pub fn snapshot(&self) -> Option<HostEndpoint> {
        self.endpoint.lock().unwrap().clone()
    }

    /// The supervisor's phase with the reason of the last restart or stop.
    pub fn phase(&self) -> HostPhase {
        self.phase.lock().unwrap().clone()
    }

    pub(crate) fn set_phase(&self, phase: HostPhase) {
        *self.phase.lock().unwrap() = phase;
    }
}

/// Запуск супервизора в фоновом потоке. `on_endpoint` дёргается на каждый
/// ready (шелл переподключает WS-клиента — аналог kamin://host-endpoint).
/// A run counts as healthy only once it stays up after READY
/// (`budget::STABLE_UPTIME`); after too many unhealthy runs in a row the
/// supervisor stops with `HostPhase::Stopped` and reports the final failure once.
#[allow(
    clippy::print_stderr,
    reason = "preserve supervisor failure diagnostics until a logger is injected"
)]
pub fn start(
    mut config: HostConfig,
    state: HostState,
    on_endpoint: Arc<dyn Fn(HostEndpoint) + Send + Sync>,
    on_stopped: impl FnOnce(String) + Send + 'static,
) {
    std::thread::Builder::new()
        .name("kamin-sidecar".into())
        .spawn(move || {
            let mut budget = RestartBudget::default();
            while !state.stopping() {
                state.set_phase(HostPhase::Starting);
                let outcome = spawn::run_once(&config, &state, on_endpoint.as_ref());
                state.host_ended(outcome.clean);
                eprintln!("{}", outcome.reason);
                if state.stopping() {
                    break;
                }
                let run = RunSummary {
                    ready_for: outcome.ready_for,
                };
                config.after_run(run.ready_for.is_some());
                match budget.record(run) {
                    Decision::Restart { failures } => state.set_phase(HostPhase::Restarting {
                        failures,
                        reason: outcome.reason,
                    }),
                    Decision::GiveUp { failures } => {
                        let reason = format!(
                            "kamin-host failed {failures} times in a row; last: {}",
                            outcome.reason
                        );
                        eprintln!("{reason} — giving up; restart app");
                        state.set_phase(HostPhase::Stopped {
                            reason: reason.clone(),
                        });
                        on_stopped(reason);
                        break;
                    }
                }
                std::thread::sleep(RESTART_DELAY);
            }
        })
        .expect("spawn kamin-sidecar thread");
}
