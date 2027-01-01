//! Общий транспорт документа: один экземпляр шима для публикации и схемы.
pub fn vscode_api_shim(view_id: &str) -> String {
    include_str!("webview_transport.js")
        .replace("/*__TAKES__*/", include_str!("webview_takes.js"))
        .replace("__VIEW__", &serde_json::json!(view_id).to_string())
        .replace(
            "__STATE_LIMIT__",
            &crate::host::webview_state::MAX_SNAPSHOT_BYTES.to_string(),
        )
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    /// A console is asked for after the page was given the rest: the picture
    /// before its text was taken for the new one.
    #[test]
    fn a_page_is_not_current_before_what_it_has_asked_for_is_here() {
        let page = r#"
            const said = [], frames = [];
            const window = { __kaminDocument: 1, __kaminTarget: { owner: 'o', document: 'p' },
                addEventListener() {}, dispatchEvent() {} };
            const document = { readyState: 'complete', addEventListener() {} };
            const requestAnimationFrame = run => frames.push(run);
            const fetch = (_, request) => {
                const mark = JSON.parse(request.body).__kaminCurrent;
                if (mark) said.push(mark);
                return Promise.resolve({ ok: true, text: async () => 'ok' });
            };
            const turn = async () => {
                for (let i = 0; i < 4; i++) {
                    await new Promise(done => setImmediate(done));
                    for (const run of frames.splice(0)) run();
                }
            };
            const caughtUp = (sequence, mark) => window.__kaminDeliver([
                { owner: 'o', document: 'p', sequence, msg: { __kaminCurrent: mark } }]);
        "#;
        let steps = r#"
            (async () => {
                caughtUp(1, 1); await turn();
                let here; window.__kaminAwaits = () => new Promise(done => { here = done });
                caughtUp(2, 2); await turn(); said.push('asked');
                here(); await turn();
                window.__kaminAwaits = () => { throw new Error('of the page') };
                caughtUp(3, 3); await turn();
                process.stdout.write(JSON.stringify(said));
            })();
        "#;
        let shim = super::vscode_api_shim("shim-test")
            .replace("<script>", "")
            .replace("</script>", "");
        let script = format!("{page}\n{shim}\n{steps}");
        let out = Command::new("node").args(["-e", &script]).output().unwrap();
        let failed = String::from_utf8_lossy(&out.stderr);
        assert_eq!(
            String::from_utf8_lossy(&out.stdout),
            r#"[1,"asked",2,3]"#,
            "{failed}"
        );
    }
}
