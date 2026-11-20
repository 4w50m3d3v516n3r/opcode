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
