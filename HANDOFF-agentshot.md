# Handoff: agentshot improvements

**Target:** fork of `agentscreenshots` (npm package, provides the `agentshot` binary), v0.3.0.
Upstream: https://github.com/ArchMiha/agentshot — MIT. Clone from GitHub; the installed npm
copy ships `dist/` only (no `src/`), so patch the repo, not `node_modules`.

**Local reference install (read-only, useful for reading current behavior):**
`/Users/babrar/.nvm/versions/node/v26.5.1/lib/node_modules/agentscreenshots/dist/{index.js,capture.js,browser.js}`

**Origin of this list:** a real session building a canvas circuit simulator (`test.html`, see
*Reproduction fixture* below). Every item was hit in practice; nothing here is speculative.

---

## Why this matters

`agentshot` is the one-shot "does it look right?" tool in an agent loop. Three failure modes
cost real time in that session:

1. **No way to isolate a small region.** I needed a 90×320 corner of a 1066×945 capture. No PIL
   on the machine and `sips --cropOffset` silently no-opped (returned the full-size image).
2. **Images get downscaled before the model sees them, with no warning.** A 1066×945 PNG arrived
   at ~533×473, so a 60px/3-line status box *looked* like a 1-line box. I spent ~5 tool calls
   chasing a rendering bug that did not exist. `--json` already reports `width`/`height`, so the
   data is there — nothing acts on it.
3. **Fresh page load every run.** After mutating live app state (via a separate browser session),
   there was no way to screenshot that state; the reload discarded it.

---

## Issue index

| # | Priority | Issue | Proposed flag / change |
|---|----------|-------|------------------------|
| 1 | P1 | No arbitrary-rect crop | `--clip X,Y,W,H` |
| 2 | P1 | No JS injection before capture | `--eval JS` / `--eval-file FILE`, `--init-script FILE` |
| 3 | P1 | No console / page-error reporting | `--check-errors`, richer `--json` |
| 4 | P2 | Downscaled output is silent | stderr advisory + `--max-dim N` |
| 5 | P2 | Blank captures are written silently | blank detection + warning |
| 6 | P2 | Animated pages are non-deterministic | `--wait-for-function EXPR`, `--freeze` |
| 7 | P3 | Format/quality only via file extension | `--format`, `--quality` |
| 8 | P3 | Undocumented flags in the binary | document or remove |

---

## 1. (P1) Arbitrary-rect clip — `--clip X,Y,W,H`

**Current behavior.** Cropping is vertical-only (`--from` / `--to` / `--height`) or
element-bounded (`--selector` / `--section` / `--nth` / `--padding`). There is no way to say
"x from 400 to 900, y from 700 to 900".

**Good news: the plumbing already exists.** `capture.js` has `clampClip(clip, pageWidth,
pageHeight)` (~line 7) and already calls `page.screenshot({ clip, ... })` for selector captures
(~line 210) and a `verticalClip` for `--from/--to` (~line 219). Only the CLI surface and the
composition rules are missing.

**Desired behavior.**
- `--clip X,Y,W,H` in **page pixels** (not device pixels), same coordinate space as `--from/--to`.
- Composes with `--selector`: when both are given, the clip is **relative to the element box**
  (that is the case I actually needed — "top-left corner of this element"). Document the choice.
- Composes with `--from/--to`: intersect, don't overwrite.
- Clamp to page bounds using the existing `clampClip`. If the clip is empty after clamping,
  **fail with a clear error** (do not silently write a 1px PNG).
- `--json` reports the effective clip actually used.

**Acceptance.**
```bash
agentshot "$URL" out.png --selector "#status" --clip 0,0,200,30 --device-scale-factor 1 --json
# → PNG is 200x30; --json width/height == 200/30 and includes the clip
```

---

## 2. (P1) Pre-capture JS injection — `--eval` / `--eval-file`

**Current behavior.** Zero `page.evaluate` calls in `dist/index.js` (verified by grep). Pre-capture
mutation is limited to `--click`, `--click-if-present`, `--hover`, `--hover-if-present`,
`--wait-for`. So any state that isn't reachable by clicking is uncapturable.

**Desired behavior.**
- `--eval JS` — evaluate in the page **after** navigation/`--wait-for`/`--wait`, **before** capture.
  Repeatable, executed in order.
- `--eval-file FILE` — same, reading the script from disk. **This is the important half:** real
  test scripts are 1–5 KB with nested quotes and do not survive shell inlining. I hand-escaped
  multi-KB JS into single-quoted shell strings; that is fragile and unreadable.
- `--init-script FILE` — injected **before** page scripts run (for seeding `Math.random`, stubbing
  `requestAnimationFrame`, forcing a theme/feature flag). P2 within this feature; ship it with the
  same API if cheap.
- On evaluation error: non-zero exit, stderr message naming the failing `--eval`, and (with
  `--json`) an `error` field. Never write a screenshot of a half-mutated page and claim success.

**Acceptance.**
```bash
agentshot file://app.html out.png --eval-file setup.js --eval "document.title"      # exit 0
agentshot file://app.html out.png --eval "throw new Error('boom')"                  # exit != 0, clear stderr
```

---

## 3. (P1) Console and page-error reporting — `--check-errors`

**Current behavior.** No `page.on('console')`, no `page.on('pageerror')`, no failed-request
listener anywhere in `dist/index.js` (grep count 0). A one-shot load tells you nothing about
whether the page threw. I had to open a second tool just to ask "are there console errors?".

**Desired behavior.**
- Always collect: `console` messages of type `error` (and `warning`), uncaught `pageerror`s, and
  failed requests (status ≥ 400, plus `net::ERR_*`).
- Default: print a compact summary to **stderr** when non-empty (capture still succeeds, exit 0).
- `--check-errors`: treat any collected error as fatal → exit code 2, screenshot still written for
  inspection.
- `--json` gains `errors: [{ type, text, location }]` and `warnings: [...]`. Keep this **additive**;
  existing keys (`output`, `url`, `temporary`, `width`, `height`, `fileSizeBytes`, `durationMs`,
  `mode`) must not change.

**Acceptance.** A fixture page that calls `console.error` and throws on load: default run exits 0
with a stderr summary; `--check-errors` exits 2; `--json` lists both.

---

## 4. (P2) Downscale-aware output guard — advisory + `--max-dim N`

**The problem, precisely.** The model receiving the image may downscale it. A 1066×945 capture
arrived at roughly half size. Anything under ~20 device pixels became unreadable, and I misread a
correct UI as broken. This is **not** an agentshot bug — it is upstream of the tool — but agentshot
is the only component that knows the output dimensions, so it is the right place to warn.

**Desired behavior.**
- After writing, if the long edge exceeds a threshold (default **1024**; make it
  `--max-dim`-configurable), print to stderr:
  `note: 1066x945 output may be downscaled before the model sees it — capture the region smaller, or use --device-scale-factor 2 on a small --selector`
- `--max-dim N`: force the long edge to ≤ N (downscale the buffer, don't re-shoot).
- `--json` gains `downscaleAdvisory: true|false`.
- Suppress with `--quiet-notes` (agents need an escape hatch for CI).

**Doc change (equally important as the code).** Add a recipe to the skill/README:
> To verify small text, capture the **element** at `--device-scale-factor 2` (small element × 2 =
> legible). Do not capture a large page and zoom in mentally.

Verified working pattern from that session: a 201×60 element at DSF 2 → a 400×120 PNG that was
trivially readable.

---

## 5. (P2) Blank / near-blank capture detection

**Observed elsewhere.** An element screenshot came back as a uniform dark rectangle in a sibling
tool (agent-browser), with no warning. The same silent failure is possible here (transparent
element, off-screen node, element covered by an overlay).

**Desired behavior.** After writing, cheaply test whether the PNG is uniform (single color, or
alpha 0 everywhere). If so: stderr warning + `--json { "blank": true }`. Keep it dependency-free —
decode the PNG with whatever is already in `package.json`, or sample via a second tiny screenshot
of the same clip. `--allow-blank` silences it (legitimate for genuinely empty canvases).

**Acceptance.** Capturing a `visibility:hidden` or fully transparent element warns; capturing a
normal page does not.

---

## 6. (P2) Determinism for animated pages — `--wait-for-function`, `--freeze`

**Observed.** The fixture app runs a `requestAnimationFrame` loop with a `Math.random()` phase
offset. `--wait 1500` happened to be enough, but "wait N ms" is the only knob and it is a guessing
game: too short → half-painted canvas; too long → wasted wall clock.

**Desired behavior.**
- `--wait-for-function "EXPR"` — poll until truthy (or `--timeout`), replacing magic ms waits for
  app-level readiness (e.g. `--wait-for-function "window.__ready"`).
- `--freeze` — after load, stop `requestAnimationFrame` / `setTimeout` (inject via `--init-script`
  a shim that lets the first N frames run, or use CDP virtual time). Two consecutive runs should
  then produce identical PNGs.
- Document the recommended pattern for canvas/animated apps in README + skill.

**Acceptance.** `agentshot fixture.html a.png --freeze --wait 500` twice → pixel-identical PNGs.

---

## 7. (P3) Explicit `--format` / `--quality`

Output format is inferred from the extension only (`index.js` ~line 132: `.jpg`/`.jpeg` → jpeg,
else png). Add `--format png|jpeg` and `--quality N` for explicit control, and honour
`--format` over the extension when both are present. Low priority; parity with agent-browser.

---

## 8. (P3) Undocumented flags

`dist/index.js` accepts `--api-url`, `--license-key`, `--no-report`, which do **not** appear in
`--help`. Confirm intent with the maintainer, then either document them or remove them. `--help`
currently misdescribes the CLI surface, which costs an agent a round trip.

---

## Reproduction fixture

A single self-contained file was used for all of the above:

`/Users/babrar/Desktop/logicsim/test.html` — ~995 lines, no dependencies: a digital logic
circuit simulator with a 1200×945 canvas, a `requestAnimationFrame` loop with random clock phases,
a left-hand palette, and a `#status` overlay with three lines of small monospace text. It is
annoying in exactly the ways that stress a screenshot tool (animated canvas, tiny text,
`file://`, large min-size canvas).

Commands that were run, and the observations behind this doc:

```bash
# element capture, DSF 1 → 1066x945, arrived downscaled to the model (~issue 4)
agentshot "file://$PWD/test.html" out.png --selector "#stage" --device-scale-factor 1 --wait 1500

# same element at DSF 2 → 400x120, small text perfectly legible (the pattern to document)
agentshot "file://$PWD/test.html" out.png --selector "#status" --device-scale-factor 2 --wait 1200

# --json shape as of 0.3.0 (note: no errors/blank/clip keys — issues 1, 3, 5)
agentshot "file://$PWD/test.html" out.png --selector canvas --device-scale-factor 1 --json
# { "output", "url", "temporary", "width": 1066, "height": 945,
#   "fileSizeBytes": 40238, "durationMs": 1780, "mode": "selector" }
```

If `test.html` is not available, any page with a `requestAnimationFrame` loop, a `#status`-like
3-line text overlay, and a `console.error` on load reproduces issues 1–6.

---

## Constraints for the fork

- **MIT, no network calls of its own.** `--help` advertises this; do not break it.
- **Back-compat.** Existing flags keep their meaning and defaults, including
  `--device-scale-factor` default **2** (note: the pi skill passes `1` deliberately — don't "fix"
  the default to match).
- **`--json` changes are additive only.** Agents parse it.
- **No new heavy dependencies.** Blank detection and downscaling should use existing deps or
  minimal code.
- **Docs ship with the code.** Update `README.md` and `AGENT-INSTRUCTIONS.md` in the repo, and add
  a matching section to the pi skill file (`~/.pi/agent/skills/agentshot/SKILL.md`) — the skill is
  what agents actually read, and items 1, 2, 4 are only useful once documented there.

## Suggested order

1 → 3 → 2 (all P1; 1 is nearly free because `clampClip` exists) → 4 → 5 → 6 → 7 → 8.
After each, re-run the fixture commands above plus `agentshot doctor --json`.

## Out of scope for this fork

These were also hit in the same session but belong to **agent-browser** (separate tool), listed so
they can be filed there instead:

- `agent-browser screenshot <path>` ignored the given path and wrote to its own tmp dir, printing
  the real path only in the success line.
- `agent-browser screenshot "#status"` returned a blank/uniform image for an element that
  demonstrably rendered; `agentshot --selector` worked on the same element.
- `agent-browser errors` / `console` print nothing on success — ambiguous vs. "command broken".
- `agent-browser eval` has no `--file`/stdin form (same pain as issue 2 above).
- No live-session viewport control (only agentshot has `--viewport`), so responsive checks on
  mutated state are impossible.

And one item that is **not fixable in any skill**: image downscaling happens in the harness before
the model sees the PNG. Issue 4 is the mitigation, not the fix.