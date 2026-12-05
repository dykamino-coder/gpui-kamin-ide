//! Отдача нашего HTML браузеру: `http://kamin.localhost/<id>` → стор страниц.
//!
//! Чат Bridge и вью расширений грузятся не из сети, а из памяти приложения.
//! У WebView2 это делал перехват запросов; у CEF роль ту же играет фабрика
//! обработчиков схемы, зарегистрированная на хост `kamin.localhost`.
//!
//! Через неё же идёт обратный канал «страница → приложение»: страница шлёт
//! POST на `/__ipc` своему же хосту, и отдельный мост не нужен.

use cef::rc::*;
use cef::*;

/// Прозрачная точка 1×1 — ответ на запрос значка вкладки.
const TRANSPARENT_DOT: &[u8] = &[
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00,
    0xFF, 0xFF, 0xFF, 0x21, 0xF9, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x2C, 0x00, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3B,
];

/// Зарегистрировать обработчик. Зовётся один раз после инициализации CEF.
pub(crate) fn register() {
    let mut factory = KaminScheme::new();
    let ok = register_scheme_handler_factory(
        Some(&"http".into()),
        Some(&"kamin.localhost".into()),
        Some(&mut factory),
    );
    register_scheme_handler_factory(
        Some(&"http".into()),
        Some(&"kaminwebview.localhost".into()),
        Some(&mut factory),
    );
    if ok != 1 {
        println!("[cef] обработчик kamin.localhost не зарегистрирован");
    }
}

/// Ответ страницей из стора. Тема-блок вставляется ЗДЕСЬ, при каждой отдаче:
/// стор хранит страницу без темы, поэтому перезагрузка вью всегда получает
/// АКТИВНУЮ палитру (смена темы в рантайме — `webview_theme`).
///
/// Тем же швом заходит и глушение бесконечных анимаций без видеокарты
/// (`gpu_mode.rs`): через этот обработчик идут ВСЕ наши страницы — и чат, и
/// вью расширений, — поэтому одна вставка покрывает их разом, а перезагрузка
/// вью не может её потерять.
fn document_html(view_id: &str, resource_type: ResourceType) -> Option<String> {
    if resource_type == ResourceType::from(cef::sys::cef_resource_type_t::RT_MAIN_FRAME) {
        crate::host::webview_state::begin_document(view_id);
    }
    crate::ui::chat_webview::stored_html(view_id)
}

fn html_reply(
    view_id: &str,
    owner: &str,
    incarnation: u64,
    resource_type: ResourceType,
) -> Option<ResourceHandler> {
    let html = super::browsers::with_owner(view_id, owner, |current| {
        (current == incarnation).then(|| document_html(view_id, resource_type))
    })
    .flatten()?
    .unwrap_or_else(|| {
        println!("[cef] HTML вью {view_id} ещё не готов");
        String::new()
    });
    let theme = crate::ui::webview_theme::theme_block(
        kamin_theme::current_palette(),
        kamin_theme::current_is_light(),
    );
    let motion = super::gpu_mode::reduced_motion_block();
    reply(
        "text/html",
        format!("<script>window.__kaminIncarnation={incarnation};</script>{theme}{motion}{html}")
            .into_bytes(),
    )
}

/// Ответ произвольным телом.
///
/// Тело ВСЕГДА непустое: на пустом потоке ответ не завершался, запросы
/// копились и упирались в предел одновременных соединений — страница после
/// десятка сообщений замолкала совсем.
fn reply(mime: &str, body: Vec<u8>) -> Option<ResourceHandler> {
    let mut handler = cef::wrapper::byte_read_handler::ByteReadHandler::new(std::sync::Arc::new(
        std::sync::Mutex::new(cef::wrapper::byte_read_handler::ByteStream::new(body)),
    ));
    let stream = stream_reader_create_for_handler(Some(&mut handler))?;
    Some(
        cef::wrapper::stream_resource_handler::StreamResourceHandler::new(
            200,
            "OK".into(),
            mime.to_string(),
            Some(resource_headers()),
            Some(stream),
        ),
    )
}

/// Only the private page origin can read resources; browser identity is checked first.
fn resource_headers() -> CefStringMultimap {
    let mut headers = CefStringMultimap::new();
    headers.append("Access-Control-Allow-Origin", "http://kamin.localhost");
    headers.append("X-Content-Type-Options", "nosniff");
    headers
}

/// Собрать тело POST-запроса.
fn post_body(request: &Request) -> Option<String> {
    let data = request.post_data()?;
    let count = data.element_count();
    if count > 512 {
        return None;
    }
    let mut elements: Vec<Option<PostDataElement>> = vec![None; count];
    data.elements(Some(&mut elements));
    let mut out = Vec::new();
    for element in elements.into_iter().flatten() {
        let size = element.bytes_count();
        if size == 0 {
            continue;
        }
        if size > crate::host::webview_inbound::MAX_BODY.saturating_sub(out.len()) {
            return None;
        }
        let mut buf = vec![0u8; size];
        let got = element.bytes(size, buf.as_mut_ptr());
        buf.truncate(got);
        out.extend_from_slice(&buf);
    }
    String::from_utf8(out).ok()
}

wrap_scheme_handler_factory! {
    struct KaminScheme;
    impl SchemeHandlerFactory {
        fn create(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            _scheme_name: Option<&CefStringUtf16>,
            request: Option<&mut Request>,
        ) -> Option<ResourceHandler> {
            let request = request?;
            let url = CefStringUtf16::from(&request.url()).to_string();
            let (current, owner, incarnation)=super::browsers::request_view(browser?)?;
            let frame=frame?;
            let (authority, rest)=url.strip_prefix("http://")?.split_once('/')?;
            let (path,query)=rest.split_once('?').unwrap_or((rest,""));
            if authority=="kaminwebview.localhost" {
                let resource=path.strip_prefix("__resource/")?;
                let (id,encoded)=resource.split_once('/')?;
                if id!=current { return None; }
                let (mime,bytes)=super::resources::load(&owner,&format!("/{encoded}"))?;
                let (mime,bytes)=super::browsers::publish(&current,incarnation,|| (mime,bytes))?;
                return reply(mime,bytes);
            }
            if authority!="kamin.localhost" { return None; }
            if let Some(view_id)=path.strip_prefix("__pull/") {
                let document=query.strip_prefix("document=")?.parse::<u64>().ok()?;
                if view_id!=current || frame.is_main()!=1 { return None; }
                let messages=super::documents::pull(view_id,&owner,incarnation,document)?;
                return reply("application/json",messages.into_bytes());
            }
            match path {
                // Сообщение страницы расширению.
                "__ipc" => {
                    let accepted = frame.is_main()==1 && post_body(request).is_some_and(|body| {
                        let valid=serde_json::from_str::<serde_json::Value>(&body).ok().is_some_and(|v|v["__view"].as_str()==Some(current.as_str()));
                        valid && crate::ui::chat_webview::handle_inbound(body)
                    });
                    reply("text/plain", if accepted { b"ok".to_vec() } else { b"rejected".to_vec() })
                }
                // Ответ страницы на probe `wveval` (только сборка с probe).
                #[cfg(feature = "probe")]
                "__probe" => {
                    if let Some(body) = post_body(request) {
                        crate::probe::wv_eval::deliver(&body);
                    }
                    reply("text/plain", b"ok".to_vec())
                }
                // Своего значка у наших страниц нет — отдаём прозрачную точку,
                // иначе браузер каждый раз пишет в лог «страницы нет».
                "favicon.ico" => reply("image/gif", TRANSPARENT_DOT.to_vec()),
                view_id if view_id==current => html_reply(view_id, &owner, incarnation, request.resource_type()),
                _ => None,
            }
        }
    }
}

#[cfg(test)]
#[path = "scheme_tests.rs"]
mod webview_audit_tests;
