# ADR-004: Claude Code integration mechanism

Status: Accepted (design at M0, implementation at M6)

## Context

The spec offers two options: the Claude Agent SDK (TypeScript) in a sidecar,
or the `claude` CLI in headless mode with streaming JSON. The IDE must never
handle the user's credentials, must expose its own MCP server, and must route
tool approvals into its UI.

Checked against the installed CLI (Claude Code 2.1.329, `claude --help`):
`-p/--print`, `--input-format stream-json`, `--output-format stream-json`,
`--include-partial-messages`, `--mcp-config`, `--strict-mcp-config`,
`--permission-prompt-tool`, `--append-system-prompt`, `--resume`,
`--session-id`, `--allowedTools`/`--disallowedTools`, `--permission-mode` are
all present.

## Decision

Use the **`claude` CLI in headless streaming mode**, spawned and supervised by
the Rust core:

```
claude -p --input-format stream-json --output-format stream-json
       --include-partial-messages --verbose
       --mcp-config <generated.json> --strict-mcp-config
       --permission-prompt-tool mcp__opcode__approve
       --append-system-prompt-file <context.md>
       [--resume <session-id>]
```

- **Why not the Agent SDK sidecar:** it needs a Node runtime we would have to
  ship (tens of MB, against our size and RAM budgets) or a compiled bundle we
  would have to keep in sync with SDK releases. The CLI is already what the user
  installs and signs into; we reuse that installation and its auth untouched.
  The SDK drives the same CLI under the hood, so we lose no capability.
- **MCP server:** `opcode-mcp.exe` is a small stdio MCP server that connects to
  the running IDE over a per-session named pipe
  (`\\.\pipe\opcode-mcp-<pid>-<random>`, ACL'd to the current user). The
  generated `--mcp-config` points at it. It is only reachable while the
  Claude panel is active (the pipe is closed otherwise).
- **Approvals:** `mcp__opcode__approve` is a tool on our MCP server. Claude Code
  calls it for every permission decision, and the core shows the approval in the
  panel (with "allow for this session"). Our own mutating MCP tools go through
  the same approval path.
- **Credentials:** never read, stored or proxied. Missing `claude` → offer the
  official installer; sign-in happens in Claude Code's own flow (we open a
  terminal running `claude` for it).
- **Version pinning:** the flags are checked at runtime with `claude --help`
  and the minimum supported version is recorded. If a flag is missing, the panel
  explains which version is needed instead of failing obscurely.

## Consequences

- Rust parses the stream-json events (typed with serde, tolerant to unknown
  fields and event types).
- If the CLI's headless protocol changes, only the parser and flag set change;
  the MCP side is unaffected.
- Re-verify this choice against the then-current docs at M6 kickoff.
