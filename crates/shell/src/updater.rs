//! Updater (порт UI-части Tauri-апдейтера оригинала): фоновая проверка
//! latest.json на канале обновлений → пилюля «Update vX ⭳» в статус-баре,
//! клик = скачать инсталлер (браузер/ShellExecute). Применение (подмена exe)
//! придёт с фазой дистрибуции; канал задаётся `KAMIN_GPUI_UPDATE_URL`
//! (дистрибуции GPUI-бинаря ещё нет — dev-сборка без URL канал не опрашивает).

use crate::events::CzEvent;
use serde_json::Value;
use smol::channel::Sender;

use crate::host_link::ShellEvent;
use crate::update_download;

/// Найденное обновление из манифеста.
#[derive(Clone)]
pub struct UpdateInfo {
    pub version: String,
    pub url: String,
    /// Строчный hex; прежние серверы сумму не отдают.
    pub sha256: Option<String>,
    pub size: Option<u64>,
}

/// true если a новее b (сравнение по числовым компонентам "1.2.3").
pub fn version_newer(a: &str, b: &str) -> bool {
    let parse = |s: &str| -> Vec<u64> {
        s.trim_start_matches('v')
            .split('.')
            .map(|p| {
                p.chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect::<String>()
                    .parse()
                    .unwrap_or(0)
            })
            .collect()
    };
    let (va, vb) = (parse(a), parse(b));
    for i in 0..va.len().max(vb.len()) {
        let (x, y) = (
            va.get(i).copied().unwrap_or(0),
            vb.get(i).copied().unwrap_or(0),
        );
        if x != y {
            return x > y;
        }
    }
    false
}

/// latest.json (Tauri-формат: {version, platforms:{windows-x86_64:{url}}}
/// или упрощённый {version, url}) → UpdateInfo если новее current.
pub fn parse_latest(body: &Value, current: &str) -> Option<UpdateInfo> {
    let version = body.get("version")?.as_str()?.to_string();
    if !version_newer(&version, current) {
        return None;
    }
    let platform = body.get("platforms").and_then(|p| p.get("windows-x86_64"));
    let field = |name: &str| {
        platform
            .and_then(|p| p.get(name))
            .or_else(|| body.get(name))
    };
    Some(UpdateInfo {
        version,
        url: field("url")?.as_str()?.to_string(),
        sha256: field("sha256")
            .and_then(Value::as_str)
            .map(str::to_ascii_lowercase),
        size: field("size").and_then(Value::as_u64),
    })
}

/// Фоновая проверка канала (env `KAMIN_GPUI_UPDATE_URL`); тишина если канала
/// нет или сеть/формат не сложились (не dev-шум).
pub fn check_in_background(tx: Sender<ShellEvent>) {
    let Ok(url) = crate::environment::var("KAMIN_GPUI_UPDATE_URL") else {
        return;
    };
    std::thread::Builder::new()
        .name("kamin-updater".into())
        .spawn(move || {
            let Ok(mut resp) = crate::update_check::agent().get(&url).call() else {
                return;
            };
            let Ok(text) = resp.body_mut().read_to_string() else {
                return;
            };
            let Ok(body) = serde_json::from_str::<Value>(&text) else {
                return;
            };
            if let Some(info) = parse_latest(&body, env!("CARGO_PKG_VERSION")) {
                let _ = tx.try_send(ShellEvent::Cz(CzEvent::UpdateAvailable(info)));
            }
        })
        .ok();
}

/// Журнал шагов установки в %TEMP%\kaminide-update.log: провалы самообновления
/// случаются ПОСЛЕ выхода приложения — тосты юзер не успевает прочитать.
fn ulog(msg: &str) {
    use std::io::Write as _;
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(std::env::temp_dir().join("kaminide-update.log"))
    {
        let _ = writeln!(f, "[{}] {msg}", env!("CARGO_PKG_VERSION"));
    }
}

/// Каждые сколько байт слать событие прогресса (чаще — лишние кадры).
const TICK_BYTES: u64 = 256 * 1024;

/// Скачать проверенный инсталлятор с отчётом прогресса в статус-бар.
fn download(info: &UpdateInfo, tx: &Sender<ShellEvent>) -> Result<std::path::PathBuf, String> {
    // Каталог ПРИЛОЖЕНИЯ, не %TEMP% и не отдельная папка: (а) AppLocker
    // блокирует запуск из Temp («blocked by group policy, 1260»), (б) задача
    // Планировщика (трамплин) из свежесозданного KaminIDE-updates падала с
    // 0x80070002 «файл не найден», а из каталога установки запускается
    // стабильно — приложение само оттуда работает.
    let dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(std::path::Path::to_path_buf))
        .unwrap_or_else(std::env::temp_dir);
    let mut last_tick = None;
    update_download::download(info, &dir, &update_download::LIMITS, |done, total| {
        // Первый вызов, конец и возврат к началу видны сразу.
        let quiet = last_tick
            .is_some_and(|last| done >= last && done - last < TICK_BYTES && Some(done) != total);
        if !quiet {
            last_tick = Some(done);
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::UpdateProgress(done, total)));
        }
    })
}

/// Установка внутри приложения: скачать → запустить инсталлятор → выйти
/// (иначе он не перезапишет exe). Порт `updater_install` оригинала.
pub fn install(info: UpdateInfo, tx: Sender<ShellEvent>) {
    std::thread::spawn(move || {
        ulog(&format!(
            "install start url={} sha256={:?}",
            info.url, info.sha256
        ));
        match download(&info, &tx) {
            Ok(path) => {
                let _ = tx.try_send(ShellEvent::Cz(CzEvent::UpdateReady(path)));
            }
            Err(e) => {
                ulog(&format!("download failed: {e}"));
                let _ = tx.try_send(ShellEvent::Cz(CzEvent::UpdateInstallFailed(e)));
            }
        }
    });
}

pub fn launch(path: std::path::PathBuf, tx: Sender<ShellEvent>) {
    std::thread::spawn(move || {
        use std::os::windows::process::CommandExt as _;
        ulog(&format!("downloaded {}", path.display()));
        // Отвязанный запуск: инсталлер не должен умереть вместе с нами
        // (Job-объект родителя, консоль). BREAKAWAY может быть запрещён
        // Job'ом — тогда без него.
        const DETACH: u32 = 0x8 | 0x200; // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        const BREAKAWAY: u32 = 0x0100_0000; // CREATE_BREAKAWAY_FROM_JOB
        let spawned = std::process::Command::new(&path)
            .args(["/update", "/owned-download"])
            .creation_flags(DETACH | BREAKAWAY)
            .spawn()
            .inspect(|_| ulog("spawned with BREAKAWAY"))
            .or_else(|e| {
                ulog(&format!("BREAKAWAY spawn failed: {e} — fallback in-job"));
                std::process::Command::new(&path)
                    .args(["/update", "/owned-download"])
                    .creation_flags(DETACH)
                    .spawn()
            });
        match spawned {
            Ok(mut child) => {
                // Инцидент «скачал, закрыл приложение и всё»: мы выходили
                // мгновенно, и смерть инсталлера на старте никто не видел.
                // Даём ему прожить старт; мгновенный ненулевой выход =
                // ошибка НА ЭКРАН, приложение остаётся жить. (Если он уже
                // убил нас taskkill'ом из Install-секции — тем лучше.)
                std::thread::sleep(std::time::Duration::from_millis(1500));
                match child.try_wait() {
                    Ok(Some(status)) if !status.success() => {
                        ulog(&format!("installer exited early: {status}"));
                        crate::update_leftovers::discard(&path);
                        let _ = tx.try_send(ShellEvent::Cz(CzEvent::UpdateInstallFailed(format!(
                            "installer exited early: {status}"
                        ))));
                    }
                    _ => {
                        // НЕ process::exit(0): он пропускал CEF-шатдаун,
                        // грязный кэш ронял libcef на первом старте после
                        // апдейта (0x80000003 «у всех умерло, со второго
                        // запустилось»). Штатное закрытие окна доводит
                        // main() до web::shutdown(); инсталлер ждёт
                        // разблокировки файлов до 20с — успеваем.
                        ulog("installer alive/ok — graceful app quit");
                        let _ =
                            tx.try_send(ShellEvent::Cz(CzEvent::GracefulQuit { handoff: true }));
                    }
                }
            }
            Err(e) => {
                ulog(&format!("spawn failed: {e}"));
                crate::update_leftovers::discard(&path);
                let _ = tx.try_send(ShellEvent::Cz(CzEvent::UpdateInstallFailed(e.to_string())));
            }
        }
    });
}
#[cfg(test)]
mod tests {
    use super::{parse_latest, version_newer};

    #[test]
    fn newer_compare() {
        assert!(version_newer("0.2.5", "0.0.1"));
        assert!(version_newer("1.0.0", "0.9.9"));
        assert!(!version_newer("0.0.1", "0.0.1"));
        assert!(!version_newer("0.0.1", "0.2.0"));
        assert!(version_newer("v1.2", "1.1.9"));
    }

    #[test]
    fn parse_tauri_and_simple() {
        let tauri = serde_json::json!({
            "version": "9.9.9",
            "platforms": {"windows-x86_64": {"url": "https://x/y-setup.exe"}}
        });
        let got = parse_latest(&tauri, "0.0.1").unwrap();
        assert_eq!(got.version, "9.9.9");
        assert!(got.url.ends_with("setup.exe"));
        assert!(got.sha256.is_none() && got.size.is_none());
        let simple = serde_json::json!({"version": "9.9.9", "url": "https://x/z"});
        assert!(parse_latest(&simple, "0.0.1").is_some());
        let checked =
            serde_json::json!({"version": "9.9.9", "url": "u", "sha256": "AB12", "size": 7});
        let got = parse_latest(&checked, "0.0.1").unwrap();
        assert_eq!((got.sha256.as_deref(), got.size), (Some("ab12"), Some(7)));
        // Не новее → None
        assert!(parse_latest(&simple, "10.0.0").is_none());
    }
}
