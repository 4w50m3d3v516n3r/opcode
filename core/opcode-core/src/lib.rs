//! Opcode core services. No Tauri dependency: everything here is usable from
//! the app, from tests, and later from the MCP server.
// The settings schema is one large `json!` literal.
#![recursion_limit = "256"]

pub mod commands;
pub mod opx;
pub mod paths;
pub mod plugins;
pub mod search;
pub mod settings;
pub mod workspace;

/// Version of the public plugin API (`@opcode/api`). Plugins declare a semver
/// range against it in `engine`.
pub const API_VERSION: &str = "1.0.0";

/// Plugins written for this older API still load: v1 is a superset of it.
/// They get a deprecation warning (shown in the Plugin Manager).
pub const COMPAT_API_VERSION: &str = "0.2.0";

/// Read a JSON text file the way Windows users write them: tolerate a UTF-8
/// BOM (Windows PowerShell 5.1 and some editors add one).
pub fn read_json_text(path: &std::path::Path) -> std::io::Result<String> {
    let text = std::fs::read_to_string(path)?;
    Ok(match text.strip_prefix('\u{feff}') {
        Some(rest) => rest.to_string(),
        None => text,
    })
}

/// Compile a JSON Schema, mapping the error to a plain string.
pub(crate) fn compile_schema(schema: &serde_json::Value) -> Result<jsonschema::Validator, String> {
    jsonschema::validator_for(schema).map_err(|e| e.to_string())
}

/// Collect a validator's errors for `value` into one readable message.
pub(crate) fn validation_errors(
    validator: &jsonschema::Validator,
    value: &serde_json::Value,
) -> Option<String> {
    let errors: Vec<String> = validator
        .iter_errors(value)
        .map(|e| {
            let path = e.instance_path().to_string();
            if path.is_empty() {
                e.to_string()
            } else {
                format!("{path}: {e}")
            }
        })
        .collect();
    if errors.is_empty() {
        None
    } else {
        Some(errors.join("; "))
    }
}
