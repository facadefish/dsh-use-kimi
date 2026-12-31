<div align="center">

<img src="icon.svg" alt="dsh-use-kimi — Kimi Code plugin icon for DeepSeek Harness" width="112">

# dsh-use-kimi · Kimi Collaboration Panel

**Bring local Kimi Code into DeepSeek Harness as a reviewer sub-service: a right-side collaboration list + six agent tools.**

[简体中文](README.md) | [English](README.en.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-2ea44f?style=flat-square)](LICENSE)
[![DSH plugin](https://img.shields.io/badge/DSH-plugin-6f42c1?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness)
[![dsh topic](https://img.shields.io/badge/topic-dsh%20%7C%20plugin-0b7285?style=flat-square)](https://github.com/topics/dsh-plugin)
[![dependencies: none](https://img.shields.io/badge/dependencies-none-4b6fff?style=flat-square)](#development--tests)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)

</div>

> **In one line**: DSH plans and coordinates; Kimi reviews plans and verifies results. This plugin hands work to Kimi over **ACP**, shows what was sent, what Kimi did and what came back in the right-side **Kimi Collaboration** panel, and lets you answer approvals, follow up, and check quota there.
>
> Since v0.4.0 the main transport is ACP (a `kimi acp` child process); a running `kimi web` is no longer needed. KAP is only an optional read-only quota source and an optional cross-device session import.

---

## Table of contents

| Getting started | How it works | Reference |
| :--- | :--- | :--- |
| [Why](#why)<br>[Features](#features)<br>[Quick start](#quickstart)<br>[Six tools](#tools) | [Architecture](#how)<br>[Security boundary](#security)<br>[Configuration](#config) | [FAQ](#faq)<br>[Known limits](#limits)<br>[Docs](#docs)<br>[Roadmap](#roadmap) |

<a id="why"></a>

## Why

At key checkpoints the DSH main agent needs a second reviewer: hand over a plan or artifact to Kimi, get comments back, then continue. Running Kimi in a terminal loses the thread of what was sent and where approval is needed.

This plugin brings that loop into DSH:

- **Dispatch**: the main agent calls `kimi_handoff`; Kimi is not used as the DSH main model.
- **See everything**: the right panel lists each task as “sent content → Kimi progress → returned result”, expandable, copyable, editable and re-sendable.
- **Controlled approvals**: when Kimi requests permission under its own rules, the approval card appears only in the sidebar; no approval tool is exposed to the model.
- **Quota visibility**: the usage strip shows 5-hour/7-day used ratios, reset times and pressure; offline it says unavailable instead of faking data.
- **No browsing of all Kimi sessions**: only this plugin's own collaboration threads are kept and shown; no model tool or general session browser lists or reads other Kimi Code sessions. With `kapContinuationEnabled` explicitly on, only the local `kimi web` session picker lists them read-only for manual import.

<a id="features"></a>

## Features

| Capability | Description |
| :--- | :--- |
| ACP child process | One `kimi acp` per thread on demand, JSON-RPC over stdio; idle reclamation; process tree ended on stop/uninstall |
| Threads & task list | Multiple threads per DSH session (create/rename/delete); tasks record prompt, thinking, tool trace, result and status |
| Right panel | Header: connection dot, usage bar, reviewer row (separate static seam; Kimi Code only), thread switcher, model/thinking/mode selects, settings; body: task-card timeline; footer: direct message/follow-up input |
| Approval card | Renders `toolCall` fields (command, file changes, paths) from `session/request_permission`; buttons follow `options[].kind` and send back the original `optionId` |
| Safe default | New sessions are explicitly set to `default` (manual approval) via `session/set_mode` and read back; `auto`/`yolo` only when the user switches explicitly |
| Usage strip | Read-only access to the local running `kimi web` OAuth endpoint; unavailable when not running/logged in; never auto-starts `kimi web` |
| Diagnostics | One-click, 7-check read-only self-check in Settings (Kimi version, ACP initialize, login/quota, settings file, DSH profile); local report only, never writes files, never records tokens/secrets, and never includes session text or user input |
| KAP import (optional) | When explicitly enabled in Settings, read-only lists local `kimi web` Kimi sessions and imports one as a new collaboration thread; requires a successful `session/load` replay, otherwise rolls back and never creates a replacement via `session/new`; off by default |
| Auto-open | When the main agent submits a task and you are viewing that DSH session, the right panel opens and focuses the latest task |

<a id="quickstart"></a>

## Quick start

### Requirements

1. **Kimi Code** with `kimi acp`, logged in (`kimi login`).
2. **DeepSeek Harness ≥ 0.4.0-rc.2** (`engines.dsh = ">=0.4.0-rc.2 <0.5.0-0"`) with the Web UI (`http://127.0.0.1:3080` by default).
3. Node.js ≥ 20 (the one bundled with DSH is fine).

### Install

> Not published to npm. Pick one:

**A. GitHub Release (recommended, once published)**

```bash
dsh plugin --profile web add https://github.com/facadefish/dsh-use-kimi/releases/download/v0.5.0/dsh-use-kimi-0.5.0.tgz
```

**B. From a local checkout**

```bash
git clone https://github.com/facadefish/dsh-use-kimi.git
cd dsh-use-kimi
dsh plugin --profile web add .
```

**C. Bundled installer (no CLI syntax to remember)**

```bash
node bin/install.mjs --profile web          # link this checkout
node bin/install.mjs --profile web --pack   # npm pack, then install the tarball
node bin/install.mjs --profile web --dry-run --dsh "pnpm dsh"
```

**D. From the DSH UI**

Plugins → Discover → Install, or Plugins → local folder / tarball.

Reload the DSH Web page. A **Kimi Collaboration** tab appears at the top of the right sidebar; it can also be opened from the **Kimi Collaboration** card on the right sidebar's Start page. Settings (binary path, default model, thinking, mode, cwd, idle minutes, usage poll seconds) are at the bottom of the panel.

### First use

1. Open **Kimi Collaboration** from the right sidebar tab or the Start page card, or ask DSH in chat to have Kimi review something (the agent calls `kimi_handoff`).
2. Check the connection dot is green. If the usage strip says unavailable, no local `kimi web` is running; reviews still work over ACP.
3. The task card shows what was sent, live progress and the final result; an approval card appears when Kimi needs permission.
4. Type in the footer to follow up; “Resend” submits a new attempt without rewriting history.

<a id="tools"></a>

## Six tools

All tools are bound to the calling DSH session (`exec.agent.id`) and only see that session's own threads.

| Tool | Purpose | Key parameters |
| :--- | :--- | :--- |
| `kimi_handoff` | Submit a review/verification task to Kimi in the current thread (always creates a new handoff task) | `prompt` (required), `title`, `context`, `model`, `thinking`, `wait` (seconds, default 0, max 900) |
| `kimi_followup` | Append a follow-up to the SAME thread / ACP session as an existing task; never creates a thread and cannot override model/thinking/mode; when the thread is busy the follow-up is queued and returns `busy`/`queuePosition` | `taskId` (required), `prompt` (required), `title`, `wait` (seconds, default 0, max 900) |
| `kimi_status` | Non-blocking status of one task, or recent tasks of the current thread | `taskId`, `limit` (default 5, max 50) |
| `kimi_wait` | Wait for a task to finish and return its result; **a timeout is reported as still waiting, not a failure** | `taskId`, `timeoutSeconds` (seconds, default 300, max 900) |
| `kimi_cancel` | Cancel the current turn of a task (`session/cancel`), without killing the process or deleting the thread | `taskId` |
| `kimi_usage` | Read-only quota/usage/reset time/pressure/suggestion | none |

**Deliberately absent**:

- Any approval-answering tool (`kimi_approve` etc.) — approvals are submitted only from the panel: same-origin `Origin` plus a per-SSE-connection random `x-kimi-panel-token` bound to the `sessionId`, and model-facing tool output never carries approval ids/options. **Trust boundary:** the token is issued to any caller already authenticated by DSH Web that opens `/kimi/api/events` for that session; it stops cross-site posts, cross-session submissions and model tools approving directly, but it is not a separate user-identity check — a program holding DSH Web credentials that can open the same-session SSE stream can still obtain it.
- `kimi_sessions`, `kimi_delete` and any all-session management.

<a id="how"></a>

## How it works

```
DSH main agent ──kimi_handoff/kimi_wait──▶ Host plugin (manager + ACP client)
                                             │  JSON-RPC over stdio (kimi acp)
                                             ▼
                                       Kimi Code (model / tools / permission rules)
                                             │  session/update stream
Browser "Kimi Collaboration" panel ◀── SSE /kimi/api/events ── Host (threads/tasks/approvals/usage)
        │  POST /kimi/api/tasks, /permissions/:id/resolve
        └───────────────────────────────────────────────▶ Host
```

- **ACP client** (`lib/acp.js`): spawns `kimi acp`, runs `initialize` → `session/new` (or `session/resume`), sends `session/prompt` serially per thread, folds `session/update` notifications into task progress, and handles Kimi's reverse requests (file read/write, terminal, permission approval).
- **Threads & tasks** (`lib/threads.js` + `lib/manager.js`): persisted per DSH session at `~/.dsh/dsh-use-kimi/threads/<dshSessionId>.json` (thread, ACP sessionId, cwd, config, task list with attempts). After restart it tries `session/resume`; on failure it shows a notice and falls back to a fresh Kimi session.
- **Permission modes**: after `session/new` the manager calls `session/set_mode` → `default` and reads back the effective mode; mismatch fails closed before any prompt.
- **Quota** (`lib/usage.js`): reads `~/.kimi-code/server.token` and running `kimi web` instances, calls the read-only OAuth endpoint with the token; the token never leaves the Host process.
- **Routes** (`lib/routes.js`): same-origin `/kimi/api/*` (`state`, `settings`, `usage`, `events`, `threads/...`, `tasks/...`, `permissions/:id/resolve`) with Origin checks; SSE events only reach the matching `sessionId` stream, and approvals additionally require the per-connection `x-kimi-panel-token`.

<a id="security"></a>

## Security boundary

- **The model cannot approve**: no approval tool exists; approval responses only go through the panel's same-origin routes. Even with DSH `approval policy=never`, Kimi approvals are still decided in the sidebar.
- **Manual by default**: `default` mode asks according to Kimi's own permission rules; `auto`/`yolo` may auto-approve more operations and are shown with a risk hint — only applied when the user explicitly selects them.
- **Local first**: threads, tasks and settings live in `~/.dsh/dsh-use-kimi/`; the plugin adds no telemetry or cloud sync. **Note**: prompts, context, file contents and tool results are sent to Kimi's model service as part of normal requests.
- **No token storage by the plugin**: quota queries use `server.token` only in Host memory against loopback `kimi web`; it never appears in the frontend, SSE, task storage or tool output.
- **No auto-start of `kimi web`**: quota shows unavailable when offline; reviews use ACP and do not depend on KAP.
- **Optional KAP read-only import**: off by default; when enabled, lists local `kimi web` sessions for you to pick one and import; never sends prompts to KAP or rewrites Kimi session files; import requires a successful `session/load` replay and rolls back on failure.
- **Kimi session files are not rewritten**: only the read-only quota endpoint is called; thread mappings live in the plugin's own directory.

<a id="config"></a>

## Configuration

Settings live in `~/.dsh/dsh-use-kimi/settings.json` (override root with `DSH_USE_KIMI_HOME`), edited from the panel settings section or by hand:

| Key | Default | Meaning |
| :--- | :--- | :--- |
| `kimiBin` | `""` | Override `kimi` executable; empty = auto (`KIMI_CODE_HOME/bin` or PATH) |
| `defaultModel` | `""` | Default model for new threads; empty = Kimi `config.toml` default |
| `defaultThinking` | `""` | Default thinking depth: `low` / `high` / `max`; empty = default |
| `defaultMode` | `default` | Default permission mode: `default` / `plan` / `auto` / `yolo` |
| `defaultCwd` | `""` | Fallback working directory when the DSH session has none |
| `idleMinutes` | `15` | Reclaim idle ACP child processes after N minutes (0 = never) |
| `usagePollSeconds` | `120` | Usage poll interval (0 = manual refresh only) |
| `kapContinuationEnabled` | `false` | Allow read-only listing/import of local `kimi web` (KAP) sessions; off by default |

Environment variable `KIMI_CODE_HOME` selects the Kimi account directory (used by both the ACP child and quota lookup).

<a id="faq"></a>

## FAQ

- **Why not KAP (`kimi web`) as the main channel?** ACP is the standard editor/agent ↔ Kimi protocol with streaming updates, permission requests, session resume and model/mode switching, started on demand as a child process. KAP fits cross-device continuation and read-only quota as an optional capability.
- **Why can't I see all Kimi Code sessions?** By default, by design: the plugin only manages its own collaboration threads, avoiding exposure or accidental edits of other sessions. From v0.5.0 you can explicitly enable `kapContinuationEnabled` to read-only list local `kimi web` sessions and import one manually; without it, no other sessions are read or shown.
- **Quota says unavailable?** Start `kimi web` and log in; the plugin never launches it automatically.
- **`kimi acp` fails or reports `auth_error`?** Run `kimi login`, then `kimi -p "return OK"` to verify the account; for account concurrency/anti-abuse restrictions follow the service notice — the plugin does not bypass it.
- **Can multiple Kimi threads run in parallel?** Tasks within one thread run serially; different threads in the same DSH session each keep an independent ACP session and can run concurrently, with SSE isolated per DSH session. This does not include cross-DSH-session parallel monitoring or a standalone daemon. Account-level concurrency limits are up to Kimi.
- **Why is a task waiting for permission?** Kimi requested permission under `default` mode; resolve it on the task's approval card or stop the task.

<a id="limits"></a>

## Known limits

- One running task per thread (queued); cancel only stops the current turn.
- If resuming the original ACP session fails, a normal local thread starts a fresh Kimi session and shows a notice (history is kept); a KAP-imported thread reports the error and keeps its original context instead of starting a replacement session.
- Quota depends on a running local `kimi web`; offline/unlogged shows unavailable.
- `default` mode is not “every operation asks”: Kimi may run some safe commands (e.g. `echo`) directly under its own rules; the plugin does not alter that.
- Follow-up text after reject/edit is sent as a new follow-up message, not as a field on the same request.
- No fallback for DSH < 0.4.0-rc.2 right-sidebar APIs.
- v0.2.x features (KAP session browsing, auto-start `kimi web`, `kimi_approve`/`kimi_reply`/`kimi_sessions`) were removed; v0.5.0's KAP import is an explicit, opt-in, read-only import; see [CHANGELOG](CHANGELOG.md).

<a id="docs"></a>

## Docs

| Document | Audience | Content |
| :--- | :--- | :--- |
| [User guide (Chinese, HTML)](docs/GUIDE.html) | First-time users | Analogies, step-by-step, self-check quiz |
| [Details](docs/DETAIL.md) (Chinese) | Users & maintainers | Protocol details, permissions, data, privacy, FAQ |
| [Architecture](docs/ARCHITECTURE.md) (Chinese) | Maintainers | Modules, data flow, storage, lifecycle |
| [Compatibility](docs/COMPATIBILITY.md) (Chinese) | Maintainers | DSH 0.4.0-rc.2 API audit and verification record |
| [Changelog](CHANGELOG.md) | Everyone | Version history |

<a id="roadmap"></a>

## Roadmap

- **v0.4.0**: ACP mainline, right-side collaboration panel, five tools, approval cards, explicit safe mode, read-only usage.
- **v0.4.1**: `kimi_followup` same-thread follow-up tool (`kimi_handoff` no longer exposes `kind`); resend revision / attempt records; transactional config switching with read-back and partial-failure rollback, panel distinguishes actual vs pending values; tool trace merges out-of-order updates, expandable details, truncation markers and budget limits.
- **v0.5.0 (current)**: diagnostics/self-check (7 read-only checks + panel report; no tokens, secrets, session text or user input); optional KAP cross-device session import (off by default, explicit import, rollback on `session/load` failure with no replacement session); bundled installer; parallel multi-thread subscription within one DSH session feasibility verified (independent threads/ACP sessions run independently, SSE isolated per session; no cross-DSH-session parallel monitoring or standalone process).
- **Not planned**: using Kimi as the DSH main model; browsing all Kimi Code sessions; multi-account systems.

<a id="development"></a>

## Development & tests

```bash
npm test    # dependency-free node:test: fake kimi ACP server + manifest + plugin smoke
```

- Tests drive the real `lib/manager.js` and `lib/acp.js` with a fake `kimi acp` script (`tests/fake-kimi.mjs`, launched via `tests/fake-kimi.cmd` on Windows); no Kimi quota is consumed.
- Layout: `index.js` Cordis entry; `lib/acp.js` ACP client; `lib/manager.js` threads/tasks/approvals/scheduling; `lib/threads.js` persistence; `lib/usage.js` read-only quota; `lib/routes.js` same-origin routes; `lib/tools.js` six model tools; `client.js` right panel (no build step).
- The repo has **no `@deepseek-ai/*` dependency** so installation cannot fail on module resolution; `client.js` registers through the DSH client module loader.

## License

[MIT](LICENSE)
