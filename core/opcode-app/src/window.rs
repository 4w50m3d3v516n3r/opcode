use tauri::window::{Effect, EffectsBuilder};
use tauri::{Theme, WebviewWindow};

/// Apply the Windows 11 backdrop material. Unsupported systems ignore it and
/// the UI falls back to opaque surfaces (it reads the same setting).
pub fn apply_material(window: &WebviewWindow, material: &str) {
    let effect = match material {
        "mica" => Some(Effect::Mica),
        "acrylic" => Some(Effect::Acrylic),
        _ => None,
    };
    let config = effect.map(|e| EffectsBuilder::new().effect(e).build());
    let _ = window.set_effects(config);
}

/// Keep the native parts (Mica tint, resize borders) in step with the theme.
pub fn set_theme_kind(window: &WebviewWindow, kind: &str) {
    let theme = if kind == "light" {
        Theme::Light
    } else {
        Theme::Dark
    };
    let _ = window.set_theme(Some(theme));
}

/// Tauri's WebView2 arguments when none are given (wry's default).
const DEFAULT_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";

/// The WebView2 browser arguments for the main window, when the environment
/// asks for more than Tauri's default: `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`
/// (set by msedgedriver for the E2E tests: some WebView2 installs ignore it
/// once the app passes arguments of its own) and `OPCODE_WEBVIEW_ARGS`
/// (test diagnostics, e.g. `--enable-logging --v=1`). `None`: Tauri's default.
pub fn browser_args() -> Option<String> {
    let var = |name| std::env::var(name).ok().filter(|v| !v.trim().is_empty());
    let extra: Vec<String> = [
        var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"),
        var("OPCODE_WEBVIEW_ARGS"),
    ]
    .into_iter()
    .flatten()
    .collect();
    if extra.is_empty() {
        return None;
    }
    Some(merge_browser_args(DEFAULT_BROWSER_ARGS, &extra))
}

/// Joins argument strings, one `--disable-features` for them all: Chromium
/// keeps only the last one given.
fn merge_browser_args(base: &str, extra: &[String]) -> String {
    let mut disabled: Vec<String> = Vec::new();
    let mut rest: Vec<String> = Vec::new();
    for arg in std::iter::once(base)
        .chain(extra.iter().map(String::as_str))
        .flat_map(split_args)
    {
        match arg.strip_prefix("--disable-features=") {
            Some(list) => {
                for f in list.split(',').filter(|f| !f.is_empty()) {
                    if !disabled.iter().any(|d| d == f) {
                        disabled.push(f.to_string());
                    }
                }
            }
            None => rest.push(arg),
        }
    }
    if !disabled.is_empty() {
        rest.insert(0, format!("--disable-features={}", disabled.join(",")));
    }
    rest.join(" ")
}

/// Splits at whitespace outside double quotes; quotes are kept.
fn split_args(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    for c in s.chars() {
        if c == '"' {
            quoted = !quoted;
        }
        if c.is_whitespace() && !quoted {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(c);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{merge_browser_args, split_args};

    #[test]
    fn one_disable_features_for_all() {
        let extra = vec![
            "--remote-debugging-port=0 --disable-features=IgnoreDuplicateNavs,msWebOOUI"
                .to_string(),
            "--enable-logging --v=1".to_string(),
        ];
        assert_eq!(
            merge_browser_args("--disable-features=msWebOOUI,msPdfOOUI", &extra),
            "--disable-features=msWebOOUI,msPdfOOUI,IgnoreDuplicateNavs --remote-debugging-port=0 --enable-logging --v=1"
        );
    }

    #[test]
    fn quoted_values_stay_whole() {
        assert_eq!(
            split_args(r#"--log-file="C:\a b\x.log"  --v=1"#),
            vec![r#"--log-file="C:\a b\x.log""#, "--v=1"]
        );
    }
}
