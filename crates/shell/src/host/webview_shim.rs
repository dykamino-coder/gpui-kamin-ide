//! Общий транспорт API webview для публикации хоста и ответов обработчика схемы.

/// Шим acquireVsCodeApi. `view_id` вшивается в каждый вью, чтобы мост знал
/// адресата. __kaminDeliver — вход для расширение→вебвью (MessageEvent).
pub fn vscode_api_shim(view_id: &str) -> String {
    // JSON-строка id (кавычки/эскейп) — безопасная вставка в JS
    let v = serde_json::Value::String(view_id.to_string()).to_string();
    let body = concat!(
        "<script>(function(){var s=window.__kaminInitialState,n=0,d=window.__kaminDocument;var V=__VIEW__;",
        // Отправка — обычный POST на свой же хост: страницу отдал
        // `web/scheme.rs`, так что запрос свой и отдельный канал не нужен.
        "function P(o){o.__view=V;o.document=d;var s=JSON.stringify(o);",
        "fetch('/__ipc',{method:'POST',body:s})}",
        "var pending=null,busy=false,retry=null;",
        "function S(){if(busy||!pending)return;var o=pending;pending=null;busy=true;",
        "Promise.resolve().then(function(){return fetch('/__ipc',{method:'POST',body:o})})",
        ".then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.text()})",
        ".then(function(t){if(t!=='ok')throw new Error('snapshot rejected')})",
        ".then(function(){busy=false;S()},function(e){busy=false;",
        "console.warn('KaminIDE setState: retrying snapshot',e);",
        "if(pending){S()}else{var v=JSON.parse(o);v.sequence=++n;pending=JSON.stringify(v);retry=setTimeout(function(){retry=null;S()},500)}})}",
        "var api={postMessage:function(m){P({__kaminWebview:true,msg:m})},",
        "getState:function(){return s},",
        "setState:function(v){var j=JSON.stringify(v);",
        "if(j!==undefined&&new TextEncoder().encode(j).length>__STATE_LIMIT__){",
        "throw new RangeError('KaminIDE setState: snapshot exceeds __STATE_LIMIT__ UTF-8 bytes')}",
        "pending=JSON.stringify({__view:V,__kaminState:true,document:d,sequence:++n,state:j===undefined?undefined:JSON.parse(j)});",
        "s=v;if(retry){clearTimeout(retry);retry=null}S();return v}};",
        "window.acquireVsCodeApi=function(){return api};",
        // Доставка ДО подписки страницы теряется: ответы на стартовые invoke
        // (skills:list, get-config, tab:list) приходят, пока бандл ещё грузится,
        // и страница ждёт их вечно — Skills висел скелетонами. Копим до
        // DOMContentLoaded, потом отдаём в исходном порядке.
        "var q=[],ready=document.readyState!=='loading';",
        "function D(m){window.dispatchEvent(new MessageEvent('message',{data:m}))}",
        "if(!ready){document.addEventListener('DOMContentLoaded',function(){",
        "ready=true;for(var j=0;j<q.length;j++)D(q[j]);q.length=0})}",
        "window.__kaminDeliver=function(b){for(var i=0;i<b.length;i++){",
        "if(ready){D(b[i])}else{q.push(b[i])}}};",
        // Забор пачки по номеру (путь CEF). Цепочка обещаний держит ПОРЯДОК:
        // запросы уходят параллельно, а разбирать их вразнобой нельзя —
        // сообщения чата перемешаются.
        "window.__kaminPull=function(){window.__kaminChain=(window.__kaminChain||",
        "Promise.resolve()).then(function(){return fetch('/__pull/'+V)",
        ".then(function(r){return r.json()}).then(function(b){if(b.length){window.__kaminDeliver(b)}})",
        ".catch(function(){})})};",
        "})();</script>"
    );
    body.replace("__VIEW__", &v).replace(
        "__STATE_LIMIT__",
        &crate::host::webview_state::MAX_SNAPSHOT_BYTES.to_string(),
    )
}
