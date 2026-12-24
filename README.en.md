<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="app/host/public/brand/basedstrata-lockup-compact-dark.svg">
    <img src="app/host/public/brand/basedstrata-lockup-compact-light.svg" alt="BasedStrata" width="200">
  </picture>
</p>

<h3 align="center">Strata 0.2.35 + Basalt 0.11.0 — a local chat that looks after its own model engine</h3>

<p align="center">
  <a href="README.md">Русский</a> ·
  <a href="https://github.com/Niko1221/Strata">Strata</a> ·
  <a href="https://github.com/jesdga95/basalt">Basalt</a> ·
  <a href="https://basalt.jgulfo.com">basalt.jgulfo.com</a>
</p>

---

**BasedStrata** is a working Strata build where the app brings up and looks after the **Basalt** engine
itself: it reads `/health` and `/metrics`, shows the live readings in the Monitor and the sidebar,
and switches models on the fly — no restart, no hand-edited configs.

## What it does

- **One engine, several models.** A profile can list several `.basalt` packages; the engine card offers all
  of them, and switching models is Basalt's own swap (`POST /v1/load`): the model you leave is parked or
  unloaded by the engine's memory floors. The conversation context is remembered per model.
- **A live Monitor.** Tokens per second, the context window in use, the queue, the engine version — from the
  engine's own answers, not guesses.
- **An engine card in Settings.** Status, versions and file paths — read-only, all in place.
- **DeskDive included.** The installer ships DeskDive — desktop control: screen capture, click, text input and wait. On first start it appears in Settings → Tools as the `deskdive` tool server; a switch turns it on or off.
- **Its own look.** Basalt's amber palette over Strata's emerald, the BasedStrata mark, a dark stone theme.

## The models in this profile

| Model | Package | Context |
|---|---|---|
| Qwen4-35B-A3B | `Qwen4-35B-A3B-NVFP4.basalt` | up to 1,048,576, `spec` 32 |
| Qwen4-35B-A3B-Pi-Agent-v5-Uncensored | `Qwen4-35B-A3B-Pi-Agent-v5-Uncensored-NVFP4.basalt` | up to 1,048,576, `spec` 32 |

The weights are not in the repository: the app looks for the `.basalt` packages in its models folder and,
when one is missing, says where to put it.

## Branches

- `basedstrata-0228` — the current and freshest one: Strata 0.2.35 + Basalt 0.11.0, changes on top of tag `v0.2.35`.
  The default branch on GitHub is this one: every build update lands there.
- `main` — a mirror of upstream Strata, for future rebases.

The differences from upstream are only the engine integration, the BasedStrata brand and the Monitor changes.

## Build

```bash
cd app/host
npm install
npm run build          # dist for the host
npm run typecheck      # tsc --noEmit
node --test --test-timeout=180000 tests/basalt-monitor.test.mjs tests/basalt-models.test.mjs tests/chat-image-fit.test.mjs
```

The installer is built from five stages — `control`, `harness`, `basalt`, `deskdive` and the UI (none of them is in the
repository): `stage-control.py`, `stage-basalt.py`, `stage-harness.mjs`, `stage-deskdive.py`, then `npm ci && npm run build`
in `app/desktop`. The details are in the scripts and the commit history.

## Links and authorship

- Strata's code — [Niko1221/Strata](https://github.com/Niko1221/Strata), MIT (the `LICENSE` file).
- The Basalt engine — [jesdga95/basalt](https://github.com/jesdga95/basalt), site [basalt.jgulfo.com](https://basalt.jgulfo.com).
- This repository is a personal build and is not connected with the authors of Strata and Basalt; their names
  and trademarks belong to them.