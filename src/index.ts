#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { basename, dirname, extname, join } from 'node:path';
import { ensureBrowserInstalled } from './browser.js';
import { capture } from './capture.js';
import { runDoctor } from './doctor.js';
import { removeLegacyUsageQueue } from './legacy.js';
import { formatStatus, getStatus } from './status.js';
import type { CaptureOptions, CaptureResult, ClipRect } from './types.js';

const ISSUES_URL = 'https://github.com/ArchMiha/agentshot/issues';

type ParsedCommand =
	| { name: 'capture'; options: CaptureOptions }
	| { name: 'auth'; json: boolean }
	| { name: 'logout'; json: boolean }
	| { name: 'status'; json: boolean }
	| { name: 'doctor'; json: boolean }
	| { name: 'feedback'; json: boolean }
	| { name: 'install-browser'; force: boolean; json: boolean }
	| { name: 'instructions' }
	| { name: 'help' }
	| { name: 'version' };

function printHelp() {
	console.log(`agentshot: local website screenshots for AI coding agents

Usage:
  agentshot URL OUTPUT [options]
  agentshot URL --temp [options]
  agentshot URL NAME --temp [options]
  agentshot status [--json]
  agentshot doctor [--json]
  agentshot install-browser [--force] [--json]
  agentshot instructions
  agentshot feedback
  agentshot auth | logout     Removed in 0.3; both just explain that there is
                              no account, and are kept so saved commands work
  agentshot --version

Examples:
  agentshot "http://127.0.0.1:5200/design" "./shots/design.png"
  agentshot "http://127.0.0.1:5200/design" --temp
  agentshot "http://127.0.0.1:5200/design" "hero.png" --temp
  agentshot "http://127.0.0.1:5200/design" "./shots/hero.png" --height 1200
  agentshot "http://127.0.0.1:5200/design" "./shots/cards.png" --from 1800 --to 2500
  agentshot "http://127.0.0.1:5200/design" "./shots/borders.png" --selector "section:has-text('Borders')" --padding 24
  agentshot "http://127.0.0.1:5200/design" "./shots/page.png" --scroll --wait 1000

Capture options:
  --wait MS                 Wait after load/scroll before capture
  --scroll                  Scroll through the page first to trigger lazy-loaded content
  --selector SELECTOR       Capture the first matching Playwright/CSS selector
  --section SELECTOR        Alias for --selector
  --nth INDEX               Capture selector match by zero-based index (default: 0)
  --padding PX              Add padding around selector screenshots (default: 0)
  --height PX               Capture from --from/top to this height; defaults from 0
  --from PX                 Vertical crop start, page pixels
  --to PX                   Vertical crop end, page pixels
  --clip X,Y,W,H            Crop an arbitrary rectangle, page pixels. With
                            --selector it is measured from the element's
                            top-left corner; with --from/--to the two
                            rectangles are intersected.
  --width PX                Browser viewport width (default: 1280)
  --viewport-height PX      Browser viewport height (default: 900)
  --viewport WIDTHxHEIGHT   Set viewport width and height together
  --wait-for CSS            Wait for a selector before capture
  --wait-for-function EXPR  Poll a JS expression in the page until truthy,
                            bounded by --timeout. Replaces guessing with --wait
                            for app-level readiness (e.g. "window.__ready")
  --eval JS                 Evaluate JS in the page after navigation, --wait-for,
                            click/hover actions, --scroll, and --wait, but
                            before the capture. Repeatable; runs in the order
                            given. A throwing script fails the run; no
                            screenshot is written
  --eval-file FILE          Same as --eval, but the script is read from a file:
                            the form for multi-line scripts that do not survive
                            shell quoting. Repeatable
  --init-script FILE        Inject a script before page scripts run, so the
                            page sees it while parsing. For seeding state or
                            stubbing APIs at load. Repeatable
  --freeze                  Best-effort deterministic capture of animated
                            pages: two consecutive runs produce identical
                            PNGs. A pre-load shim seeds Math.random and stops
                            requestAnimationFrame loops at the point agentshot
                            takes control (right before --eval and the shot),
                            with a small frame cap and time limit as a backstop,
                            and CSS animations are disabled at capture time.
                            Pages whose nondeterminism does not flow through
                            those APIs (Date.now(), canvas noise, web fonts,
                            video) can still vary
  --click SELECTOR          Click a required selector before capture; repeatable
  --click-if-present SELECTOR
                            Try to click a selector before capture; repeatable
  --hover SELECTOR          Hover a required selector before capture; repeatable
  --hover-if-present SELECTOR
                            Try to hover a selector before capture; repeatable
  --wait-until STATE        load, domcontentloaded, or networkidle (default: load)
  --timeout MS              Navigation/action timeout (default: 30000)
  --browser NAME            chromium auto-detects local Chrome/Chromium, or use chrome channel
  --headed                  Show the browser window
  --no-full-page            Capture only viewport when no selector/crop is used
  --device-scale-factor N   Device scale factor (default: 2)
  --note-above-dim N        Long edge, in device pixels, above which a stderr
                            note warns that image APIs may downscale the image
                            before the model sees it (default: 1024). Advisory
                            only: agentshot warns and never resizes the image.
                            Suppress the note with --quiet-notes
  --check-errors            Exit with code 2 if the page logged an error or
                            threw, after still writing the screenshot
  --quiet-notes             Suppress advisory notes on stderr
  --allow-blank             Do not warn when the capture is a single uniform
                            colour
  --format png|jpeg         Force the output format. Overrides the file
                            extension when both are given
  --quality N               JPEG quality, 1-100. JPEG only; passing it with
                            PNG output is an error
  --temp                    Save to OS temp dir; optional OUTPUT becomes filename hint
  --json                    Print machine-readable JSON

Legacy flags (accepted and ignored, so 0.2 commands keep working):
  --no-report               Removed with usage reporting in 0.3
  --api-url URL             No-op; there is no API any more
  --license-key KEY         No-op; there is no license key any more

Environment:
  AGENTSHOT_BROWSER_PATH            Use this Chrome/Chromium executable
  AGENTSHOT_CHROME_PATH             Alias for AGENTSHOT_BROWSER_PATH
  AGENTSHOT_SKIP_BROWSER_INSTALL=1  Skip the browser download during npm install

agentshot is free and open source (MIT). It needs no account or license key
and makes no network calls of its own. Bugs and ideas: ${ISSUES_URL}
`);
}

function parsePositiveNumber(value: string, name: string) {
	const parsed = Number(value);

	if (!Number.isFinite(parsed) || parsed <= 0) {
		throw new Error(`${name} must be a positive number.`);
	}

	return parsed;
}

function parseInteger(value: string, name: string) {
	const parsed = Number.parseInt(value, 10);

	if (!Number.isFinite(parsed) || parsed < 0) {
		throw new Error(`${name} must be a positive integer.`);
	}

	return parsed;
}

function parseClip(value: string): ClipRect {
	const parts = value.split(',').map((part) => part.trim());

	if (parts.length !== 4 || parts.some((part) => !/^\d+$/.test(part))) {
		throw new Error('--clip must be four non-negative integers: X,Y,W,H.');
	}

	const [x, y, width, height] = parts.map(Number);

	if (width === 0 || height === 0) {
		throw new Error('--clip width and height must be greater than 0.');
	}

	return { x, y, width, height };
}

function readValue(args: string[], index: number, option: string) {
	const value = args[index + 1];

	if (!value || value.startsWith('--')) {
		throw new Error(`${option} requires a value.`);
	}

	return value;
}

function getDefaultCaptureOptions(url: string, output: string): CaptureOptions {
	return {
		url,
		output,
		temporary: false,
		width: 1280,
		viewportHeight: 900,
		deviceScaleFactor: 2,
		waitMs: 0,
		timeoutMs: 30_000,
		scroll: false,
		actions: [],
		selector: null,
		selectorIndex: 0,
		padding: 0,
		fromY: null,
		toY: null,
		clipHeight: null,
		clip: null,
		format: null,
		quality: null,
		checkErrors: false,
		quietNotes: false,
		noteAboveDim: 1024,
		allowBlank: false,
		fullPage: true,
		waitForSelector: null,
		evalScripts: [],
		initScripts: [],
		waitForFunction: null,
		freeze: false,
		waitForLoadState: 'load',
		browser: 'chromium',
		headed: false,
		json: false
	};
}

function slugifyFilename(value: string) {
	return (
		value
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 64) || 'capture'
	);
}

function getTempCaptureOutput(url: string, nameHint: string | null = null, format: 'png' | 'jpeg' | null = null) {
	const id = randomUUID().replace(/-/g, '').slice(0, 4);

	// An explicit --format wins over both the filename hint and the default, so
	// the temp file is never named .png while containing JPEG bytes.
	const extensionFor = (hint: string) => {
		if (format === 'jpeg') {
			return '.jpg';
		}

		if (format === 'png') {
			return '.png';
		}

		return hint === '.jpg' || hint === '.jpeg' ? hint : '.png';
	};

	if (nameHint) {
		const name = basename(nameHint);
		const hintExtension = extname(name).toLowerCase();
		const stem = hintExtension ? name.slice(0, -hintExtension.length) : name;

		return join(tmpdir(), 'agentshot', `${slugifyFilename(stem)}-temp-${id}${extensionFor(hintExtension)}`);
	}

	let source = 'capture';

	try {
		const parsed = new URL(url);
		if (parsed.protocol === 'data:') {
			source = 'data-url';
		} else {
			const host = parsed.hostname || parsed.protocol.replace(':', '') || 'capture';
			const path = parsed.pathname === '/' ? '' : parsed.pathname;
			source = `${host}${path}`;
		}
	} catch {
		source = url;
	}

	const slug = slugifyFilename(source);

	return join(tmpdir(), 'agentshot', `${slug}-temp-${id}${extensionFor('.png')}`);
}

// --api-url and --license-key belonged to the hosted service in 0.2 and earlier.
// They are still accepted, with their value, so saved commands keep working.
const LEGACY_VALUE_OPTIONS = new Set(['--api-url', '--license-key']);

function parseJsonOnlyOptions(args: string[]) {
	let json = false;

	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];

		if (arg === '--json') {
			json = true;
		} else if (LEGACY_VALUE_OPTIONS.has(arg)) {
			readValue(args, index, arg);
			index += 1;
		} else {
			throw new Error(`Unknown option: ${arg}`);
		}
	}

	return { json };
}

function parseInstallBrowser(args: string[]): ParsedCommand {
	let force = false;
	let json = false;

	for (const arg of args) {
		if (arg === '--force') {
			force = true;
		} else if (arg === '--json') {
			json = true;
		} else {
			throw new Error(`Unknown option: ${arg}`);
		}
	}

	return { name: 'install-browser', force, json };
}

function parseCapture(args: string[]): ParsedCommand {
	if (args.length < 1) {
		throw new Error('Capture requires URL and OUTPUT, or URL with --temp.');
	}

	const [url, maybeOutput, ...maybeRest] = args;
	const output = maybeOutput && !maybeOutput.startsWith('--') ? maybeOutput : null;
	const rest = output ? maybeRest : args.slice(1);
	const temporary = rest.includes('--temp');

	if (!output && !temporary) {
		throw new Error('Capture requires OUTPUT unless --temp is used.');
	}

	const options = getDefaultCaptureOptions(url, temporary ? '' : output!);
	options.temporary = temporary;

	for (let index = 0; index < rest.length; index += 1) {
		const arg = rest[index];

		switch (arg) {
			case '--wait':
				options.waitMs = parseInteger(readValue(rest, index, arg), arg);
				index += 1;
				break;
			case '--scroll':
				options.scroll = true;
				break;
			case '--selector':
			case '--section':
				options.selector = readValue(rest, index, arg);
				index += 1;
				break;
			case '--nth':
				options.selectorIndex = parseInteger(readValue(rest, index, arg), arg);
				index += 1;
				break;
			case '--padding':
				options.padding = parseInteger(readValue(rest, index, arg), arg);
				index += 1;
				break;
			case '--height':
				options.clipHeight = parseInteger(readValue(rest, index, arg), arg);
				index += 1;
				break;
			case '--from':
				options.fromY = parseInteger(readValue(rest, index, arg), arg);
				index += 1;
				break;
			case '--to':
				options.toY = parseInteger(readValue(rest, index, arg), arg);
				index += 1;
				break;
			case '--clip':
				options.clip = parseClip(readValue(rest, index, arg));
				index += 1;
				break;
			case '--format': {
				const value = readValue(rest, index, arg);

				if (value !== 'png' && value !== 'jpeg') {
					throw new Error('--format must be png or jpeg.');
				}

				options.format = value;
				index += 1;
				break;
			}
			case '--check-errors':
				options.checkErrors = true;
				break;
			case '--quiet-notes':
				options.quietNotes = true;
				break;
			case '--note-above-dim': {
				const value = readValue(rest, index, arg);
				const parsed = Number(value);

				if (!Number.isInteger(parsed) || parsed <= 0) {
					throw new Error('--note-above-dim must be a positive integer.');
				}

				options.noteAboveDim = parsed;
				index += 1;
				break;
			}
			case '--allow-blank':
				options.allowBlank = true;
				break;
			case '--quality': {
				const value = Number(readValue(rest, index, arg));

				if (!Number.isInteger(value) || value < 1 || value > 100) {
					throw new Error('--quality must be a whole number between 1 and 100.');
				}

				options.quality = value;
				index += 1;
				break;
			}
			case '--width':
				options.width = parseInteger(readValue(rest, index, arg), arg);
				index += 1;
				break;
			case '--viewport-height':
				options.viewportHeight = parseInteger(readValue(rest, index, arg), arg);
				index += 1;
				break;
			case '--viewport': {
				const value = readValue(rest, index, arg);
				const match = value.match(/^(\d+)x(\d+)$/i);

				if (!match) {
					throw new Error('--viewport must look like 1280x900.');
				}

				options.width = parseInteger(match[1], '--viewport width');
				options.viewportHeight = parseInteger(match[2], '--viewport height');
				index += 1;
				break;
			}
			case '--wait-for':
				options.waitForSelector = readValue(rest, index, arg);
				index += 1;
				break;
			case '--wait-for-function':
				options.waitForFunction = readValue(rest, index, arg);
				index += 1;
				break;
			case '--eval':
				options.evalScripts.push({ flag: '--eval', source: readValue(rest, index, arg) });
				index += 1;
				break;
			case '--eval-file': {
				const path = readValue(rest, index, arg);
				let source: string;

				try {
					source = readFileSync(path, 'utf8');
				} catch {
					throw new Error(`Cannot read the script for --eval-file: ${path}`);
				}

				options.evalScripts.push({ flag: '--eval-file', source });
				index += 1;
				break;
			}
			case '--init-script': {
				const path = readValue(rest, index, arg);

				if (!existsSync(path)) {
					throw new Error(`Cannot read the script for --init-script: ${path}`);
				}

				options.initScripts.push(path);
				index += 1;
				break;
			}
			case '--freeze':
				options.freeze = true;
				break;
			case '--click':
				options.actions.push({
					type: 'click',
					selector: readValue(rest, index, arg),
					optional: false
				});
				index += 1;
				break;
			case '--click-if-present':
				options.actions.push({
					type: 'click',
					selector: readValue(rest, index, arg),
					optional: true
				});
				index += 1;
				break;
			case '--hover':
				options.actions.push({
					type: 'hover',
					selector: readValue(rest, index, arg),
					optional: false
				});
				index += 1;
				break;
			case '--hover-if-present':
				options.actions.push({
					type: 'hover',
					selector: readValue(rest, index, arg),
					optional: true
				});
				index += 1;
				break;
			case '--wait-until': {
				const value = readValue(rest, index, arg);

				if (value !== 'load' && value !== 'domcontentloaded' && value !== 'networkidle') {
					throw new Error('--wait-until must be load, domcontentloaded, or networkidle.');
				}

				options.waitForLoadState = value;
				index += 1;
				break;
			}
			case '--timeout':
				options.timeoutMs = parseInteger(readValue(rest, index, arg), arg);
				index += 1;
				break;
			case '--browser': {
				const value = readValue(rest, index, arg);

				if (value !== 'chromium' && value !== 'chrome') {
					throw new Error('--browser must be chromium or chrome.');
				}

				options.browser = value;
				index += 1;
				break;
			}
			case '--headed':
				options.headed = true;
				break;
			case '--no-full-page':
				options.fullPage = false;
				break;
			case '--device-scale-factor':
				options.deviceScaleFactor = parsePositiveNumber(readValue(rest, index, arg), arg);
				index += 1;
				break;
			case '--temp':
				break;
			case '--json':
				options.json = true;
				break;
			case '--no-report':
				// Accepted for 0.2 compatibility; there is no reporting to turn off.
				break;
			case '--api-url':
			case '--license-key':
				// Accepted for 0.2 compatibility; the value is ignored.
				readValue(rest, index, arg);
				index += 1;
				break;
			default:
				throw new Error(`Unknown option: ${arg}`);
		}
	}

	// Resolved after parsing: --format overrides the filename hint, and --quality
	// is only meaningful once the encoder is known.
	if (temporary) {
		options.output = getTempCaptureOutput(url, output, options.format);
	} else if (options.format === null) {
		const extension = extname(options.output).toLowerCase();
		options.format = extension === '.jpg' || extension === '.jpeg' ? 'jpeg' : 'png';
	}

	if (options.quality !== null && options.format === 'png') {
		throw new Error(
			'--quality only applies to JPEG output. Re-run with --format jpeg, or a .jpg output path.'
		);
	}

	return { name: 'capture', options };
}

function parseArgs(args: string[]): ParsedCommand {
	const first = args[0];

	if (!first || first === '--help' || first === '-h' || first === 'help') {
		return { name: 'help' };
	}

	if (first === '--version' || first === '-v' || first === 'version') {
		return { name: 'version' };
	}

	if (first === 'instructions') {
		if (args.length > 1) {
			throw new Error('Usage: agentshot instructions');
		}

		return { name: 'instructions' };
	}

	// auth, logout and feedback only print a message now, so they accept any
	// arguments that older versions took (a key, a feedback message, --kind ...).
	if (first === 'auth' || first === 'logout' || first === 'feedback') {
		return { name: first, json: args.includes('--json') };
	}

	if (first === 'status') {
		return { name: 'status', ...parseJsonOnlyOptions(args.slice(1)) };
	}

	if (first === 'doctor') {
		return { name: 'doctor', ...parseJsonOnlyOptions(args.slice(1)) };
	}

	if (first === 'install-browser') {
		return parseInstallBrowser(args.slice(1));
	}

	return parseCapture(args);
}

async function readPackageVersion() {
	const currentFile = fileURLToPath(import.meta.url);
	const packageJsonPath = join(dirname(currentFile), '..', 'package.json');

	try {
		const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8')) as { version?: string };
		return packageJson.version ?? '0.1.0';
	} catch {
		return '0.1.0';
	}
}

async function readAgentInstructions() {
	const currentFile = fileURLToPath(import.meta.url);
	const instructionsPath = join(dirname(currentFile), '..', 'AGENT-INSTRUCTIONS.md');
	return readFile(instructionsPath, 'utf8');
}

function truncate(text: string, limit = 200) {
	return text.length > limit ? `${text.slice(0, limit - 1)}\u2026` : text;
}

// Advisory output only ever goes to stderr, so --json on stdout stays clean and
// machine-parseable. A clean page prints nothing at all.
function printCaptureNotes(result: CaptureResult, options: CaptureOptions) {
	const lines: string[] = [];

	if (result.errors.length > 0) {
		lines.push(`page reported ${result.errors.length} error(s):`);

		for (const error of result.errors) {
			lines.push(`  [${error.type}] ${truncate(error.text)}`);
		}
	}

	if (result.warnings.length > 0 && !options.quietNotes) {
		lines.push(`page reported ${result.warnings.length} warning(s):`);

		for (const warning of result.warnings) {
			lines.push(`  [${warning.type}] ${truncate(warning.text)}`);
		}
	}

	if (result.blank && !options.allowBlank) {
		lines.push(
			'warning: this capture is a single uniform colour, so it is probably blank. ' +
				'The element may be hidden, transparent, or covered by an overlay. ' +
				'Pass --allow-blank if a blank capture is expected.'
		);
	}

	if (result.downscaleAdvisory && !options.quietNotes) {
		lines.push(
			`note: ${result.width}x${result.height} may be downscaled before the model sees it. ` +
				'agentshot only warns here; it never resizes the image. Capture a smaller region, ' +
				'use --device-scale-factor 1, or raise the warning limit with --note-above-dim N. ' +
				'Suppress this note with --quiet-notes.'
		);
	}

	// --format jpeg into shot.png silently writes JPEG bytes a .png-trusting
	// consumer mis-decodes. Warn about the disagreement in both directions;
	// advisory only — renaming the file would surprise callers.
	if (!options.quietNotes) {
		const extension = extname(result.output).toLowerCase();
		const extensionFormat = extension === '.jpg' || extension === '.jpeg' ? 'jpeg' : 'png';

		if (extensionFormat !== result.format) {
			lines.push(
				`note: --format ${result.format} wrote ${result.format.toUpperCase()} bytes to ` +
					`${result.output}, but its extension (${extension || 'none'}) implies ` +
					`${extensionFormat}. Rename the file or drop --format so callers can trust ` +
					`the extension; --json reports the format actually written (${result.format}).`
			);
		}
	}

	for (const line of lines) {
		console.error(line);
	}
}

function printMessage(json: boolean, message: string, extra: Record<string, unknown> = {}) {
	if (json) {
		console.log(JSON.stringify({ ok: true, ...extra, message }, null, 2));
	} else {
		console.log(message);
	}
}

async function run() {
	await removeLegacyUsageQueue();

	const command = parseArgs(process.argv.slice(2));

	if (command.name === 'help') {
		printHelp();
		return;
	}

	if (command.name === 'version') {
		console.log(await readPackageVersion());
		return;
	}

	if (command.name === 'instructions') {
		console.log((await readAgentInstructions()).trim());
		return;
	}

	if (command.name === 'auth') {
		printMessage(
			command.json,
			'agentshot is free and open source. It needs no account and no license key, so there is nothing to authenticate.'
		);
		return;
	}

	if (command.name === 'logout') {
		printMessage(
			command.json,
			'agentshot is free and open source. It keeps no account or license key, so there is nothing to log out of.'
		);
		return;
	}

	if (command.name === 'feedback') {
		printMessage(
			command.json,
			`Report bugs and ideas as a GitHub issue: ${ISSUES_URL}\nagentshot makes no network calls of its own, so it does not send feedback itself.`,
			{ url: ISSUES_URL }
		);
		return;
	}

	if (command.name === 'status') {
		const status = await getStatus(await readPackageVersion());
		console.log(command.json ? JSON.stringify(status, null, 2) : formatStatus(status));
		return;
	}

	if (command.name === 'doctor') {
		const result = await runDoctor();

		if (command.json) {
			console.log(JSON.stringify(result, null, 2));
		} else {
			console.log(`agentshot doctor: ${result.status}`);

			for (const check of result.checks) {
				console.log(`${check.status.padEnd(4)} ${check.name}: ${check.message}`);
			}
		}

		if (result.status === 'fail') {
			process.exitCode = 1;
		}

		return;
	}

	if (command.name === 'install-browser') {
		const result = await ensureBrowserInstalled({ force: command.force });

		if (command.json) {
			console.log(JSON.stringify(result, null, 2));
		} else {
			console.log(result.message);

			if (result.status === 'skipped' && result.reason === 'system_browser_found') {
				console.log('Use `agentshot install-browser --force` to download Playwright Chromium anyway.');
			}
		}

		return;
	}

	try {
		const result = await capture(command.options);

		if (command.options.json) {
			console.log(JSON.stringify(result, null, 2));
		} else {
			console.log(
				`Captured ${result.width}x${result.height} -> ${result.output} (${(result.durationMs / 1000).toFixed(1)}s)`
			);
		}

		printCaptureNotes(result, command.options);

		// The screenshot is already on disk, so a page error is reported rather than
		// raised: exit 2 still leaves the image available for inspection.
		if (command.options.checkErrors && result.errors.length > 0) {
			process.exitCode = 2;
		}
	} catch (error) {
		// A failed capture (including a throwing --eval) must never look like a
		// success: the message goes to stderr naming the failing flag, and with
		// --json a machine-readable payload goes to stdout. Additive: success
		// payloads keep their existing keys.
		const message = error instanceof Error ? error.message : String(error);

		console.error(message);

		if (command.options.json) {
			console.log(JSON.stringify({ ok: false, error: message }, null, 2));
		}

		process.exitCode = 1;
	}
}

run().catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});
