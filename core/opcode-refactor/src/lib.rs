//! Refactoring orchestrator (ADR-015): plans from clangd, the
//! `opcode-refactord` sidecar and AI-generated edits; guards; atomic
//! multi-file apply; one-step undo/redo; the sidecar client.

pub mod checkpoint;
pub mod compiledb;
pub mod engine;
pub mod filerename;
pub mod format;
pub mod guard;
pub mod history;
pub mod paths;
pub mod plan;
pub mod rename;
pub mod session;
pub mod text;
pub mod transact;
