//! Сигналы загрузки главного документа CEF связываются с поколением renderer.
use cef::*;
cef::wrap_load_handler! {
    pub(super) struct ViewLoad { id: String, incarnation: u64 }
    impl LoadHandler {
        fn on_load_start(&self, _browser: Option<&mut Browser>, frame: Option<&mut Frame>, _transition: TransitionType) {
            if let Some(frame) = frame.filter(|f| f.is_main() != 0) {
                let url = CefStringUtf16::from(&frame.url()).to_string();
                super::browsers::navigating(&self.id, self.incarnation, &url);
            }
        }
        fn on_load_end(&self, _browser: Option<&mut Browser>, frame: Option<&mut Frame>, _status: ::std::os::raw::c_int) {
            if frame.is_some_and(|f| f.is_main() != 0) {
                super::browsers::loaded(&self.id, self.incarnation);
            }
        }
    }
}
