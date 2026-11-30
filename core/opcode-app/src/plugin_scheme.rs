//! `opcode-plugin://<plugin-id>/<path>`: serves files from a plugin's own
//! folder and nothing else (ADR-003). On Windows WebView2 reaches it as
//! `http://opcode-plugin.localhost/<plugin-id>/<path>`.

use opcode_core::plugins::resolve_inside;
use tauri::http::{Request, Response, StatusCode, header};
use tauri::{Manager, Runtime, UriSchemeContext};

use crate::state::AppState;

pub const SCHEME: &str = "opcode-plugin";

pub fn handle<R: Runtime>(
    ctx: UriSchemeContext<'_, R>,
    req: Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let state = ctx.app_handle().state::<AppState>();
    let path = percent_decode(req.uri().path());
    let mut parts = path.trim_start_matches('/').splitn(2, '/');
    let (Some(id), Some(rel)) = (parts.next(), parts.next()) else {
        return error(StatusCode::BAD_REQUEST, "expected /<plugin-id>/<path>");
    };
    let dir = match state.plugins.read().unwrap().get(id) {
        Some(p) => p.dir.clone(),
        None => return error(StatusCode::NOT_FOUND, "unknown plugin"),
    };
    let Some(file) = resolve_inside(&dir, rel) else {
        return error(StatusCode::FORBIDDEN, "path escapes the plugin folder");
    };
    match std::fs::read(&file) {
        Ok(bytes) => {
            let mut r = Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, content_type(rel))
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header(header::CACHE_CONTROL, "no-store");
            if content_type(rel) == "text/html" {
                // Webview panels (sandboxed iframes): only the plugin's own
                // files, inline code allowed, no network (ADR-013).
                r = r.header("Content-Security-Policy", webview_csp(id));
            }
            r.body(bytes).unwrap()
        }
        Err(_) => error(StatusCode::NOT_FOUND, "file not found"),
    }
}

pub fn webview_csp(plugin: &str) -> String {
    let own = format!("http://opcode-plugin.localhost/{plugin}/");
    format!(
        "default-src 'none'; script-src {own} 'unsafe-inline'; style-src {own} 'unsafe-inline';          img-src {own} data: blob:; font-src {own} data:; connect-src 'none'; frame-src 'none';          form-action 'none'; base-uri 'none'"
    )
}

fn error(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(msg.as_bytes().to_vec())
        .unwrap()
}

fn content_type(path: &str) -> &'static str {
    match path
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "js" | "mjs" => "text/javascript",
        "json" => "application/json",
        "html" => "text/html",
        "css" => "text/css",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3])
            && let Ok(b) = u8::from_str_radix(hex, 16)
        {
            out.push(b);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::percent_decode;

    #[test]
    fn decodes_percent_sequences() {
        assert_eq!(percent_decode("/hello/a%20b.js"), "/hello/a b.js");
        assert_eq!(percent_decode("/x%2Fy"), "/x/y");
        assert_eq!(percent_decode("/bad%2"), "/bad%2");
        assert_eq!(percent_decode("/bad%zz"), "/bad%zz");
    }
}
