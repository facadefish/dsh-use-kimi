<div align="center">

<img src="icon.svg" alt="dsh-use-kimi — Kimi Code plugin for DeepSeek Harness" width="112">

# dsh-use-kimi · Kimi Workbench

**Bridge your local Kimi Code into DeepSeek Harness: a live sidebar panel plus six agent tools.**

[简体中文](README.md) | [English](README.en.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-2ea44f?style=flat-square)](LICENSE)
[![DSH plugin](https://img.shields.io/badge/DSH-plugin-6f42c1?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness)
[![dsh topic](https://img.shields.io/badge/topic-dsh%20%7C%20plugin-0b7285?style=flat-square)](https://github.com/topics/dsh-plugin)
[![dependencies: none](https://img.shields.io/badge/dependencies-none-4b6fff?style=flat-square)](#development)
[![build: none](https://img.shields.io/badge/build-none-7da1de?style=flat-square)](#development)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![GitHub stars](https://img.shields.io/github/stars/facadefish/dsh-use-kimi?style=flat-square&label=%E2%98%85&color=08c)](https://github.com/facadefish/dsh-use-kimi/stargazers)

<img src="docs/images/panel.png" alt="Kimi Workbench sidebar panel in DeepSeek Harness: usage card, session list, live timeline and approval card" width="100%">

<sub>Real v0.2 screenshot; account nickname and quota numbers are masked.</sub>

</div>

> **One line**: DSH plans and orchestrates, Kimi runs the long tasks. This plugin gives them one shared sidebar — see progress, gate risky tool calls, hand off work.
>
> `dsh-use-kimi` is a [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) plugin that connects to your local **Kimi Code** (KAP) service and turns it into a live panel with approvals, usage and six agent tools. The KAP token never leaves the DSH host process.

---

## Contents

| Get started | Capabilities | Reference |
| :--- | :--- | :--- |
| [Why](#why)<br>[Features](#features)<br>[Quick start](#quickstart)<br>[Six tools](#tools) | [How it works](#how)<br>[Security](#security)<br>[Configuration](#config) | [FAQ](#faq)<br>[Limitations](#limits)<br>[Docs](#docs)<br>[Roadmap](#roadmap) |

<a id="why"></a>

## Why this plugin

DSH and Kimi Code are two pipelines that cannot see each other: one is your AI development environment, the other lives in a terminal.

That creates three daily annoyances:

- **Window juggling** — you cannot tell what Kimi is doing without switching back to the terminal.
- **Broken approvals** — Kimi pauses before writing a file or running a command, but you are inside DSH and never notice.
- **Copy-paste handoffs** — sending a DSH task to Kimi means copying the prompt, pasting it, then coming back for the result.

`dsh-use-kimi` folds all three into one panel:

| Before | With the plugin |
| --- | --- |
| Terminal ↔ DSH switching | Every turn visible in one sidebar |
| Approvals wait in the terminal | Approval card with tool target and countdown |
| Copy-paste prompts | One `kimi_handoff` call, result returned |
| Quota unknown until you hit the limit | 5-hour / 7-day usage and pressure tier, always visible |

<a id="features"></a>

## Features

- **Connection health** — discovers the local KAP service (token + instance files), starts `kimi web` when needed, flips to "offline" within seconds and reconnects automatically.
- **Session list** — recent sessions, activity, last outcome, pending-approval markers; search by title/cwd and load more.
- **Live timeline** — KAP WebSocket frames are relayed over same-origin SSE; reasoning, tool calls and text stream token by token, with scroll anchoring that respects your reading.
- **Approval cards** — `manual` sessions park file writes and commands. The card shows the tool, target path/command and a per-second countdown. Approve / reject / cancel **only update after the server acknowledges**; failures stay on the card with a refresh action — no fake success.
- **Usage & models** — 5-hour and 7-day windows, reset times, pressure tier (ample / normal / tight / critical) and model suggestions from `/oauth/usage`; cross-checks with `kap.mjs usage --json`.
- **Send / steer / stop / create** — chat from the panel. Drafts are per-session, failed sends keep the text and offer retry, Enter sends when idle and steers while a turn is running.
- **Six tools** — callable by any DSH agent, see below.

<a id="quickstart"></a>

## Quick start

### Requirements

1. **Kimi Code ≥ 2.7**, signed in (anything that can run `kimi web`).
2. **DeepSeek Harness** installed, Web UI reachable (default `http://127.0.0.1:3080`). This plugin declares `>=0.2.2-rc.5 <0.5.0-0` and has been audited against the **0.4.0-rc.2** source.
3. **Node.js ≥ 20** for the plugin; DSH 0.4's own runtime requirement takes precedence.

### Install

**Option A — let DSH install it (recommended)**

1. Clone the repository, e.g. `~/dsh-use-kimi`:
   ```bash
   git clone https://github.com/facadefish/dsh-use-kimi.git
   ```
2. Enable Full access in DSH (installing a plugin writes to the profile).
3. Tell DSH: *install the directory `~/dsh-use-kimi` with `plugin_manager`'s `install_bundle`.*

**Option B — use the UI**

1. DSH sidebar → **Plugins** → **Add plugin** → pick this directory.
2. Confirm **Kimi Workbench / dsh-use-kimi** appears and is enabled.

**Option C — install from the GitHub Release (no clone)**

1. Add the package to your DSH profile (`web` by default — use your own):
   ```bash
   dsh plugin --profile web add https://github.com/facadefish/dsh-use-kimi/releases/download/v0.2.4/dsh-use-kimi-0.2.4.tgz
   ```
2. Restart DSH, or confirm **Kimi Workbench / dsh-use-kimi** is enabled in the plugin manager.

> You can also open **Plugins → Discover** in DSH and install `dsh-use-kimi` with one click (the catalog entry points at the current Release tarball).

No restart needed. A **Workbench** entry shows up under the sidebar's global panels.

### First run

1. Open **Workbench** from the sidebar.
2. The first open discovers KAP; if it is not running and auto-start is on, the plugin spawns `kimi web --host 127.0.0.1 --port 0 --no-open --log-level error`.
3. "Online · live" in the header means connected; recent sessions appear on the left.
4. To try approvals: create a **manual** session, ask it to write a file, and the approval card appears. Reject it — the file is never written.

> No Kimi environment? The panel shows "offline" and explains why (token not found / no instance). That is expected behaviour, not an installation failure.

<a id="tools"></a>

## Six tools

| Tool | Purpose |
| --- | --- |
| `kimi_usage` | Account, quota ratios and reset times, pressure tier, model suggestions |
| `kimi_status` | Session activity, pending approvals, latest turn summary |
| `kimi_send` | Send a prompt to an existing session (optionally wait) |
| `kimi_handoff` | Create a session + send a task (manual approval by default), optionally wait for the final answer |
| `kimi_approve` | Answer an approval request (`approved` / `rejected` / `cancelled`) |
| `kimi_cancel` | Stop the current turn (optionally cancel background tasks) |

Example:

```text
You:  Ask Kimi to split the logs under scripts/ by day — plan first, don't touch files.
DSH:  → kimi_handoff({ text: "Split logs under scripts/ by day. Plan first.", permissionMode: "manual" })
      → Session created; Kimi requests a file write; the panel shows an approval card.
You:  (click "Approve" in the panel)
DSH:  → follow up with kimi_status or the timeline
```

<a id="how"></a>

## How it works

```text
┌──────────────────────────── DSH host (Node process) ─────────────────────────┐
│  lib/kap.js     discovers/starts KAP, holds server.token, wraps REST         │
│  lib/ws.js      minimal RFC6455 client (KAP WS requires an Authorization hdr)│
│  lib/hub.js     connection state, session cache, single-session subscription │
│  lib/routes.js  /kimi/api/* (state / events / sessions / timeline / actions) │
│  lib/tools.js   the six kimi_* tools                                         │
└───────────────┬──────────────────────────────────────────────┬───────────────┘
                │ REST + WebSocket (loopback only)              │ SSE (same origin)
                ▼                                              ▼
     Kimi Code KAP service (random loopback port)      React panel in DSH
                                                       sidebar entry + main panel
```

- **Credentials stay in the host** — the token is read only in Node; the browser talks to same-origin `/kimi/api/*`.
- **Per-session subscription** — KAP's WebSocket subscribes per session; the plugin watches one session at a time and re-subscribes on switch.
- **Approval round-trip** — approve/reject goes back through KAP `interactions`; the card updates only after the server confirms.

<a id="security"></a>

## Security boundary

- **Token never leaves the host** — `~/.kimi-code/server.token` is read only by `lib/kap.js`; the client bundle, `/kimi/api/state`, SSE, the DOM and web storage never contain it.
- **Same-origin only** — requests carrying a foreign `Origin` get `403 cross-origin request rejected`.
- **Approvals are real** — rejecting truly prevents tool execution; the plugin does not cache fake success.
- **No profile edits** — the plugin does not modify the DSH profile's `package.json` / `cordis.patch.yml`; installation is handled by DSH.
- **Zero third-party dependencies** — both halves use only runtime built-ins, which keeps auditing and offline install simple.

<a id="config"></a>

## Configuration

Settings live in `~/.dsh/dsh-use-kimi/settings.json` (the v0.1 path `~/.dsh/kimi-bridge/` is still read once; the next save writes the new one):

```json
{
  "autoStart": true,
  "defaultModel": "",
  "defaultPermissionMode": "manual",
  "defaultCwd": "",
  "pollMs": 5000,
  "kimiBin": ""
}
```

| Field | Meaning |
| --- | --- |
| `autoStart` | Spawn `kimi web` when no KAP instance is found |
| `defaultModel` | Default model for new sessions (empty = KAP default) |
| `defaultPermissionMode` | `manual` / `auto` / `yolo` |
| `defaultCwd` | Default working directory (empty = current DSH session) |
| `pollMs` | Session list poll interval (1000–60000) |
| `kimiBin` | Path to `kimi` (empty = auto-detect) |

<a id="faq"></a>

## FAQ

**Do I need Kimi Code installed?**
Yes. The plugin talks to a local KAP service; it does not bundle a model or proxy your login. Without Kimi you can still read the docs and screenshots, but the panel shows "offline".

**How is this different from using `kimi` in a terminal?**
A terminal is one session at a time. The plugin puts Kimi inside DSH: multiple sessions visible, approvals in the UI, and tools that let another agent hand work over. They coexist — messages sent from the terminal show up in the panel.

**Can the frontend see the token?**
No. The client only receives sessions, usage, timeline and settings; the token stays in host memory. The repository contains no token.

**Why does an approval card not always appear?**
Only `manual` sessions park tool calls. `auto` / `yolo` sessions execute by design, and one-shot ACP subagents auto-approve according to their config.

**Does it work on Windows, macOS and Linux?**
The plugin runs wherever DSH runs; it works as long as that machine can run `kimi web`.

**The panel says "connecting" forever.**
Check that the plugin is enabled, then open `http://127.0.0.1:3080/kimi/api/state`: JSON means the host half is loaded; 404 means it is not. If `status` is `offline`, verify `kimi web` can start manually.

**Why is the session list not live?**
The session you are viewing is live over SSE; the list is polled every 5 seconds to avoid extra load on KAP.

**Does it collect data?**
No. It only talks to your local KAP service — no telemetry, no external reporting.

<a id="limits"></a>

## Known limitations (v0.2)

- One session is subscribed at a time: KAP's WS subscribes per session, and `item` / `turn` frames do not carry a session id.
- The session list is polled (5 s by default), not a full event mirror.
- Images and attachments are not rendered; text only.
- Not implemented: export, fork, archive, multi-instance, remote instances, desktop notifications, one-click digest.
- Kimi enforces a concurrency limit; `403 provider.auth_error` surfaces as a notice, not a plugin bug.

<a id="roadmap"></a>

## Roadmap

- [x] v0.1 — discovery, session list, live timeline, approvals, usage, six tools
- [x] v0.2 — P0 trust fixes, search/pagination, load earlier turns, first-load states, read-only offline snapshot
- [x] v0.2.1 — terminology unified, settings directory migrated, published via GitHub Release and the DSH plugin marketplace
- [ ] Parallel multi-session subscriptions (blocked on KAP frame session ids)
- [ ] Attachment and image previews

<a id="docs"></a>

## Documentation

| Document | Audience |
| --- | --- |
| [Guide (HTML, Chinese)](docs/GUIDE.html) | First contact: analogies, numbered steps, wireframes, self-check quiz, acceptance log |
| [Plugin details](docs/DETAIL.md) | DSH users: connection, panel, approval boundaries, limitations |
| [Architecture](docs/ARCHITECTURE.md) | Contributors: layout, modules, extension points |
| [DSH compatibility](docs/COMPATIBILITY.md) | Users and maintainers: 0.4.0-rc.2 API audit and verification |
| [Changelog](CHANGELOG.md) | Everyone: what changed per release |
| [Contributing](CONTRIBUTING.md) | Anyone filing issues or PRs |

## Project layout

```text
dsh-use-kimi/
├── index.js              # Host entry: create Hub, register routes and tools
├── client.js             # Client entry: sidebar entry + main panel (React, no build)
├── lib/
│   ├── kap.js            # KAP discovery, spawn, REST wrapper
│   ├── ws.js             # minimal RFC6455 client (KAP WS needs the auth header)
│   ├── hub.js            # connection state, session cache, SSE broadcast, actions
│   ├── routes.js         # /kimi/api/* routes (including SSE)
│   ├── tools.js          # the six kimi_* tools
│   └── settings.js       # settings read/write
├── locale/{zh,en}.json   # marketplace display copy
├── docs/                 # details, guide, architecture, screenshots
├── cordis.patch.yml      # DSH bundle entry
└── icon.svg
```

<a id="development"></a>

## Development

There is no build step: DSH's module loader loads `client.js` directly — source is the artifact.

```bash
# tests and syntax checks (no dependencies)
npm test
node --check index.js
for f in lib/*.js; do node --check "$f"; done
node --check client.js
```

After changing host code, disable and re-enable the plugin to hot-reload; editing `client.js` triggers DSH's client HMR.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for module responsibilities and extension points.

## Contributing

Issues and PRs are welcome — start with [CONTRIBUTING.md](CONTRIBUTING.md). If this plugin saves you a few window switches, a **star** is the simplest way to support it.

[![Star History Chart](https://api.star-history.com/svg?repos=facadefish/dsh-use-kimi&type=Date)](https://star-history.com/#facadefish/dsh-use-kimi&Date)

## License

[MIT](LICENSE) © facadefish

## Related

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) — the host
- [Kimi Code](https://www.kimi.com/) — KAP service and CLI
- [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) — curated DSH plugins
