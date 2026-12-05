# agentshot

Website screenshots for AI coding agents, taken on your own machine.

`agentshot` opens a page in a local Chrome/Chromium through Playwright and writes a PNG or JPEG to disk, so an agent such as Claude Code, Codex, Cursor, Windsurf or OpenCode can look at what it built. It works on localhost, preview, staging and live URLs.

It is free and open source under the MIT license. There is no account, no license key and no usage limit, and the CLI makes no network calls of its own. You need the internet only to install it, and to capture pages that are themselves on the internet.

## Install

You need Node.js 20 or newer on macOS, Linux or Windows/WSL.

```bash
npm install -g agentscreenshots
```

This installs the `agentshot` command. During install it looks for Chrome or Chromium on your machine and uses it if it finds one. If it finds none, it downloads Playwright Chromium, and that download is the only thing it fetches. To skip that step:

```bash
AGENTSHOT_SKIP_BROWSER_INSTALL=1 npm install -g agentscreenshots
agentshot install-browser   # later, if no system browser is found
```

To use a specific browser, set `AGENTSHOT_BROWSER_PATH` to its executable.

## Update

```bash
npm install -g agentscreenshots@latest
```

## Usage

```bash
# Full page
agentshot "http://127.0.0.1:5173" ".agents/screenshots/home.png"

# Lazy-loaded page
agentshot "http://127.0.0.1:5173" ".agents/screenshots/home.png" --scroll --wait 1000

# Quick capture in the OS temp folder
agentshot "http://127.0.0.1:5173" "home.png" --temp

# One section, a vertical slice, a mobile viewport
agentshot "http://127.0.0.1:5173" "pricing.png" --selector "section:has-text('Pricing')" --padding 24
agentshot "http://127.0.0.1:5173" "slice.png" --from 1600 --to 2400
agentshot "http://127.0.0.1:5173" "mobile.png" --viewport 390x844 --scroll --wait 1000

# Dismiss a cookie banner, or show a hover state, before the capture
agentshot "https://example.com" "home.png" --click-if-present "button:has-text('Reject all')" --wait 500
agentshot "http://127.0.0.1:5173" "menu.png" --hover ".nav-item" --selector ".nav-region" --padding 24

# One corner of an element, rather than the whole element
agentshot "http://127.0.0.1:5173" "corner.png" --selector "#status" --clip 0,0,200,30 --device-scale-factor 1

# Mutate the page with a script before capturing, then fail loudly if it throws
agentshot "http://127.0.0.1:5173" "state.png" --eval-file setup.js --check-errors

# Wait for real readiness instead of guessing a duration
agentshot "http://127.0.0.1:5173" "ready.png" --wait-for-function "window.__ready"

# Capture an animated page deterministically
agentshot "http://127.0.0.1:5173" "frozen.png" --freeze --wait 500
```

## Cropping a region

`--clip X,Y,W,H` crops an arbitrary rectangle, in page pixels. It composes with
the existing crop flags rather than replacing them:

- With `--selector`, the clip is measured from the **element's own top-left
  corner**, so `--selector "#status" --clip 0,0,200,30` captures the top-left
  200×30 of that element. `--padding` does not shift the origin.
- With `--from`/`--to`, the two rectangles are **intersected**.
- A clip that does not overlap the page is an error. It never silently writes a
  1-pixel PNG.

`--json` reports the effective clip in page coordinates under `clip`, so you can
see exactly what was captured rather than inferring it.

## Changing page state before the capture

`--click`, `--hover` and `--wait-for` only reach state you can reach by clicking.
For anything else:

```bash
agentshot "$URL" out.png --eval "document.querySelector('#theme').value = 'dark'"
agentshot "$URL" out.png --eval-file setup.js      # multi-line scripts
agentshot "$URL" out.png --init-script seed.js     # runs before page scripts
```

Prefer `--eval-file` for anything non-trivial. Scripts with nested quotes and
newlines do not survive being inlined into a shell command. `--init-script`
runs before the page's own scripts, which is what you want for seeding state or
stubbing an API at load time.

A script that throws fails the run: non-zero exit, stderr naming the flag that
failed, and no screenshot reported as successful.

The page can silently undo `--eval`, though. A reviewer mutated `#status` on
a page whose `requestAnimationFrame` loop re-rendered every frame, and the
mutation was gone before capture: exit 0, PNG written, indistinguishable from
"`--eval` is broken". The `requestAnimationFrame` case is fixed: `--freeze`
halts rAF repaints immediately before evals run, so a loop can no longer wipe
your mutation before capture. For any other way the page rewrites itself,
target state the page does not rewrite, or use `--init-script` for load-time
state.

## Knowing when a capture is not trustworthy

Three things used to fail silently. They now report:

- **Page errors.** Console errors, uncaught exceptions and failed requests are
  collected on every run and summarised on stderr. `--check-errors` makes them
  fatal with exit code 2 — and still writes the screenshot, so you can look at
  the broken state instead of guessing at it.
- **Blank captures.** If the written image is a single uniform colour or fully
  transparent, you get a warning and `blank: true` in `--json`. This catches a
  hidden, transparent, or overlay-covered element that would otherwise look like
  a successful screenshot of broken UI. Pass `--allow-blank` when a blank canvas
  is genuinely expected.
- **Downscaling.** Above 1024 pixels on the long edge, stderr notes that the
  image may be downscaled before the model sees it, and names
  `--note-above-dim N` so you can retune the threshold. `--note-above-dim`
  is advisory only: agentshot never resizes the image. The right threshold is
  environment-specific — model APIs and agent harnesses all differ — so it is
  configurable, and the
  1024 default is conservative: an ordinary 1280x900 capture at
  `--device-scale-factor 1` now gets a note even when it is fine. Pass
  `--quiet-notes` to suppress notes in CI.

All advisory output goes to stderr, so `--json` on stdout stays parseable, and a
clean page prints nothing at all.

Selectors are Playwright locators, so plain CSS, `text=Pricing`, `section:has-text('Pricing')` and `xpath=...` all work. Screenshots default to `--device-scale-factor 2`; use `1` for smaller files, or when a model rejects an image as too large. On live sites prefer `--wait-until load --wait 1500` to `networkidle`, which analytics and chat widgets can keep from settling.

### Verifying small text

Capturing a large page and squinting at it does not work: the image may be
downscaled before the model sees it, and small type turns into a blur. Capture
the **element** at `--device-scale-factor 2` instead — a small element doubled
is legible, where a full page doubled is merely large.

```bash
# 201x60 element at DSF 2 -> a 402x120 PNG, small monospace text readable
agentshot "$URL" "status.png" --selector "#status" --device-scale-factor 2
```

Note this is a capture-strategy fix, not something a flag can guarantee: some
downscaling happens in the agent harness rather than the model API, and
`agentshot` cannot see it.

## Output format

`--format png|jpeg` picks the encoder explicitly and overrides the file
extension: the bytes match the flag even when the filename disagrees (for
example `--format jpeg` writing to `shot.png`). That mismatch now draws a
stderr note in either direction (`--format png` writing to `shot.jpg` too).
The note is not fatal, the exit code is unchanged, the file is not renamed,
and `--json` `format` still reports what was actually encoded.
`--quiet-notes` suppresses it. `--quality N` sets JPEG quality from 1 to 100
and is an error with PNG output.

`agentshot --help` lists every option. The other commands:

```text
agentshot status            version, Node, and which browser will be used
agentshot doctor            checks that a local browser launches and output can be written
agentshot install-browser   downloads Playwright Chromium (--force to download it anyway)
agentshot instructions      prints the agent instructions
agentshot feedback          where to report bugs and ideas
```

`--json` gives machine-readable output on captures, `status` and `doctor`.

## Agent instructions

`agentshot instructions` prints a short guide for coding agents: when to capture, where to save screenshots (`.agents/screenshots/` by default), which capture fits which question, and how to troubleshoot. Paste it into your agent's instructions file, such as `AGENTS.md`, or tell the agent to run `agentshot instructions` before its first capture. The same text is in [AGENT-INSTRUCTIONS.md](./AGENT-INSTRUCTIONS.md).

## Upgrading from 0.2

Up to 0.2 the tool was AgentScreenshots, a paid service. It is now called agentshot and is free; the npm package keeps its original name, `agentscreenshots`. Update in place:

```bash
npm install -g agentscreenshots@latest
```

Version 0.3 removed licensing, usage reporting and the sign-in commands. The old flags `--no-report`, `--api-url` and `--license-key` are still accepted and ignored, so saved commands keep working. The first run deletes the old usage queue at `~/.config/agentshot/usage-queue.jsonl`. You can delete `~/.config/agentshot/config.json` too, since nothing reads it any more.

## Playground

The package ships a few offline test pages (modal, accordion, hover states, cookie banner, a tall page) under `playground/`:

```bash
PLAYGROUND_DIR="$(npm root -g)/agentscreenshots/playground"
python3 -m http.server 5197 --bind 127.0.0.1 --directory "$PLAYGROUND_DIR"
agentshot "http://127.0.0.1:5197/" ".agents/screenshots/playground.png" --scroll
```

## Development

```bash
npm install
npm run check
npm run build
npm link
agentshot --version
```

Bugs and ideas: https://github.com/ArchMiha/agentshot/issues

## License

MIT. See [LICENSE](./LICENSE).
