//! Build & run (ADR-011): project model, CMake presets and File API, build
//! plans, problem matchers, build log structure, views and templates. No
//! Tauri here; `opcode-app` runs the plans and streams events.

pub mod cmake;
pub mod log;
pub mod matchers;
pub mod project;
pub mod quick;
pub mod runner;
pub mod template;
pub mod views;
