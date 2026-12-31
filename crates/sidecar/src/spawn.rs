//! Спавн одного host-процесса + чтение stdout до его смерти
//! (порт sidecar.rs::run_once; embed-runtime режим добавится в фазе packaging).

use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;

use crate::child::{Outcome, start_owned, supervise};
use crate::ready::HostEndpoint;
use crate::{HostPhase, HostState};

/// A live host that has not reported READY within this long is stopped. The
/// dev path without a bundle transpiles the whole host first (~12 s).
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(60);

pub enum HostMode {
    /// Dev: репо kamin-ide, `node --import tsx src/kamin-host/kamin-host.ts`.
    DevRepo { repo_root: PathBuf },
    /// Packaged: распакованный runtime (kaminhost.exe + kamin-host.mjs) — фаза packaging.
    Runtime { runtime_dir: PathBuf },
}

pub struct HostConfig {
    pub mode: HostMode,
    /// Версия native shell — единый build id для incident-записей Node host и
    /// extension host. Передаётся env, пользовательские данные сюда не входят.
    pub app_version: &'static str,
    /// НАШИ данные (не трогаем прод studio.dykamino.kaminide, пока живём рядом).
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    /// «Open with KaminIDE»-цепочка (плюс dev-удобство).
    pub open_folder: Option<PathBuf>,
}

impl HostConfig {
    /// The launch folder opens a session once. A host restarted after it was
    /// ready follows the session the user is in now.
    pub(crate) fn after_run(&mut self, was_ready: bool) {
        if was_ready {
            self.open_folder = None;
        }
    }
}

/// Один запуск: спавн внутри job, ready-парсинг со сроком, ожидание смерти.
#[allow(
    clippy::print_stderr,
    clippy::disallowed_methods,
    reason = "process supervisor forwards child diagnostics and reads the profiling switch"
)]
pub fn run_once(
    config: &HostConfig,
    state: &HostState,
    on_endpoint: &(dyn Fn(HostEndpoint) + Send + Sync),
) -> Outcome {
    let mut command = match &config.mode {
        HostMode::DevRepo { repo_root } => {
            // СОБРАННЫЙ бандл, если он есть: `--import tsx` транспилирует весь
            // граф хоста на КАЖДОМ старте (и повторно в форкнутом exthost-
            // ребёнке) — замер показал ~12 с, за которые стоят ВСЕ RPC, отсюда
            // «панелей нет минуту» и «0 active». С бандлом это единицы секунд.
            // Собирается `npm run build:host:tauri` (0.9 с, 445 КБ).
            let bundle = repo_root.join("dist-host").join("kamin-host.mjs");
            let mut cmd = Command::new("node");
            cmd.current_dir(repo_root);
            if bundle.is_file() {
                // KAMIN_CPU_PROF=1 — снять профиль родителя хоста: блоки цикла
                // по 400-520 мс остались после того, как транспорт (WS-отправка
                // и приём кадров от ребёнка) оказался чист.
                if std::env::var("KAMIN_CPU_PROF").as_deref() == Ok("1") {
                    cmd.args(["--cpu-prof", "--cpu-prof-dir"])
                        .arg(std::env::temp_dir().join("kamin-cpuprof"));
                }
                cmd.arg(bundle);
            } else {
                cmd.args(["--import", "tsx", "src/kamin-host/kamin-host.ts"]);
            }
            cmd.arg(format!(
                "--builtin-dir={}",
                repo_root.join("builtin-extensions").display()
            ));
            cmd
        }
        HostMode::Runtime { runtime_dir } => {
            // kaminhost.exe = переименованный node.exe (анти taskkill /IM node.exe)
            let host_exe = runtime_dir.join("kaminhost.exe");
            let node_exe = runtime_dir.join("node.exe");
            let bin = if host_exe.exists() {
                host_exe
            } else {
                node_exe
            };
            let mut cmd = Command::new(bin);
            cmd.current_dir(runtime_dir)
                .arg(runtime_dir.join("kamin-host.mjs"))
                .arg(format!(
                    "--builtin-dir={}",
                    runtime_dir.join("builtin-extensions").display()
                ));
            cmd
        }
    };

    // One shell lifetime can supervise several parents, each with several
    // children. A cold start must never inherit a retained page's open tabs.
    static RUN: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    static EPOCH: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let run = RUN.get_or_init(|| {
        let at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        format!("{}-{at}", std::process::id())
    });
    let epoch = EPOCH.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    command
        .env("KAMIN_SHELL_RUN", run)
        .env("KAMIN_PARENT_EPOCH", epoch.to_string())
        .env("KAMIN_HOST_TRANSPORT", "stdio")
        .env("KAMIN_APP_VERSION", config.app_version)
        .arg(format!("--data-dir={}", config.data_dir.display()))
        .arg(format!("--cache-dir={}", config.cache_dir.display()))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(folder) = &config.open_folder {
        command.arg(format!("--open-folder={}", folder.display()));
    }
    let mut child = match start_owned(&mut command, |child| {
        crate::job::attach(child)?;
        #[cfg(windows)]
        if let Some(file) = state.profile {
            crate::job::hold_profile(child, file)?;
        }
        Ok(())
    }) {
        Ok(child) => child,
        Err(reason) => {
            return Outcome {
                ready_for: None,
                clean: false,
                reason,
            };
        }
    };
    state.hold_stdin(&mut child);
    supervise(child, HANDSHAKE_TIMEOUT, &|endpoint| {
        eprintln!("kamin-host ready on port {}", endpoint.port);
        state.set(endpoint.clone());
        state.set_phase(HostPhase::Ready);
        on_endpoint(endpoint);
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_launch_folder_survives_a_failed_start_and_not_a_ready_one() {
        let mut config = HostConfig {
            mode: HostMode::DevRepo {
                repo_root: PathBuf::new(),
            },
            app_version: "test",
            data_dir: PathBuf::new(),
            cache_dir: PathBuf::new(),
            open_folder: Some("project".into()),
        };
        config.after_run(false);
        assert_eq!(config.open_folder, Some("project".into()));
        config.after_run(true);
        assert_eq!(config.open_folder, None);
    }
}
