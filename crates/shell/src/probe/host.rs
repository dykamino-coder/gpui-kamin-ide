//! Хост-сторона kamin-probe: маршрутизация команд.
//! tree/metric — из probe_registry (bounds пишутся на каждый prepaint);
//! screenshot — PrintWindow нашего окна (probe_shot);
//! click/key/... — синтетический ввод, следующая итерация.

pub(crate) use crate::probe::emit::emit;
use std::sync::Arc;

use kamin_probe::{ProbeHandler, ProbeServer};
use serde_json::{Value, json};

struct ShellProbe;

impl ProbeHandler for ShellProbe {
    fn handle(&self, cmd: &str, req: &Value) -> Value {
        #[cfg(debug_assertions)]
        if let Some(reply) = crate::native_acceptance::handle(cmd, req) {
            return reply;
        }
        crate::probe::cmds::lifecycle::handle(cmd, req)
            .or_else(|| crate::probe::cmds::inspect::handle_inspect(cmd, req))
            .or_else(|| crate::probe::cmds::input::handle_input(cmd, req))
            .or_else(|| crate::probe::cmds::app::handle_app(cmd, req))
            .or_else(|| crate::probe::cmds::accept::handle_accept(cmd, req))
            .unwrap_or_else(|| json!({"ok": false, "err": format!("unknown cmd: {cmd}")}))
    }
}

/// Запуск probe-сервера. Порт: `KAMIN_PROBE_PORT` (default 9333, 0 = эфемерный).
/// Токен: `KAMIN_PROBE_TOKEN` (опционален — loopback-only dev-инструмент).
pub fn start() {
    let port: u16 = crate::environment::var("KAMIN_PROBE_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(9333);
    let token = crate::environment::var("KAMIN_PROBE_TOKEN").ok();
    // Ретраи: при перезапуске порт пару секунд держит умирающий прошлый
    // процесс — одна неудачная попытка оставляла живой инстанс БЕЗ probe
    // (стенды падали «connection refused» при работающем приложении).
    std::thread::spawn(move || {
        let listen = |port| {
            let srv = ProbeServer::start(port, token.clone(), Arc::new(ShellProbe))?;
            crate::win_integration::instance::publish(srv.port);
            crate::shutdown::listening();
            // Сервер живёт в своих потоках, хендл — только номер порта.
            println!("kamin-probe: listening on 127.0.0.1:{}", srv.port);
            std::io::Result::Ok(())
        };
        for attempt in 1..=20 {
            let Err(e) = listen(port) else { return };
            // Whoever has the port, a second start must find this program.
            if attempt == 1 && listen(0).is_err() || attempt == 20 {
                crate::shutdown::listening();
                eprintln!("kamin-probe: failed to start on {port}: {e}");
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_disconnect_is_routed_without_a_connected_client() {
        // `host::rebind` tests connect a real client to the shared slot.
        let _serial = crate::host::view_resolution::serial_test();
        let reply = ShellProbe.handle("hostDisconnect", &json!({}));
        assert_eq!(
            reply,
            json!({"ok": false, "err": "host client not connected"})
        );
    }

    #[test]
    fn keystroke_is_routed_and_validates_key_before_window_lookup() {
        let reply = ShellProbe.handle("keystroke", &json!({}));
        assert_eq!(reply["ok"], false);
        assert!(
            reply["err"]
                .as_str()
                .unwrap()
                .starts_with("key is required")
        );
    }
}
