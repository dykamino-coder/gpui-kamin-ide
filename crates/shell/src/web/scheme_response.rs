//! Responses for private documents and resources. Keep headers owned until CEF copies them.
use cef::rc::*;
use cef::*;

pub(super) fn reply(mime: &str, body: Vec<u8>) -> Option<ResourceHandler> {
    let mut reader = cef::wrapper::byte_read_handler::ByteReadHandler::new(std::sync::Arc::new(
        std::sync::Mutex::new(cef::wrapper::byte_read_handler::ByteStream::new(body)),
    ));
    let stream = stream_reader_create_for_handler(Some(&mut reader))?;
    let body = cef::wrapper::stream_resource_handler::StreamResourceHandler::new_with_stream(
        mime.into(),
        stream,
    );
    Some(KaminResponse::new(mime.into(), body))
}

wrap_resource_handler! {
    struct KaminResponse {
        mime: String,
        body: ResourceHandler,
    }
    impl ResourceHandler {
        fn open(&self, request: Option<&mut Request>, handle: Option<&mut i32>, callback: Option<&mut Callback>) -> i32 {
            self.body.open(request, handle, callback)
        }
        fn response_headers(&self, response: Option<&mut Response>, length: Option<&mut i64>, _redirect: Option<&mut CefString>) {
            if let Some(response) = response {
                response.set_status(200);
                response.set_status_text(Some(&"OK".into()));
                response.set_mime_type(Some(&self.mime.as_str().into()));
                // cef's StreamResourceHandler clones a multimap into an immutable borrowed
                // collection; set_header_map then receives null. Set headers directly here.
                response.set_header_by_name(Some(&"Access-Control-Allow-Origin".into()), Some(&"http://kamin.localhost".into()), 1);
                response.set_header_by_name(Some(&"X-Content-Type-Options".into()), Some(&"nosniff".into()), 1);
            }
            if let Some(length) = length { *length = -1; }
        }
        fn read(&self, data: *mut u8, count: i32, read: Option<&mut i32>, callback: Option<&mut ResourceReadCallback>) -> i32 {
            self.body.read(data, count, read, callback)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_resource_response_delivers_cors_and_nosniff_headers_to_cef() {
        let _ = api_hash(sys::CEF_API_VERSION_LAST, 0);
        let handler = reply("text/plain", b"resource".to_vec()).unwrap();
        let mut response = response_create().unwrap();
        let mut length = 0;
        handler.response_headers(Some(&mut response), Some(&mut length), None);
        assert_eq!(response.status(), 200);
        assert_eq!(
            CefString::from(&response.mime_type()).to_string(),
            "text/plain"
        );
        for (name, value) in [
            ("Access-Control-Allow-Origin", "http://kamin.localhost"),
            ("X-Content-Type-Options", "nosniff"),
        ] {
            assert_eq!(
                CefString::from(&response.header_by_name(Some(&name.into()))).to_string(),
                value
            );
        }
        assert_eq!(length, -1);
    }
}
