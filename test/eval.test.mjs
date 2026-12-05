// Features under test: pre-capture JS injection (`--eval`, `--eval-file`,
// `--init-script`) and app-level readiness (`--wait-for-function`).
// HANDOFF-agentshot.md issue 2 and issue 6.
//
// Every test below is transcribed from a requirement the handoff states. None
// of these flags exists in dist/ yet, so the CLI answers `Unknown option: ...`
// and exits 1 — a test that only asserted "exit code is not 0" or matched a
// loose /--eval/ would therefore pass today and prove nothing. Each test
// carries an explicit `Unknown option` guard (see assertFlagExists) plus a real
// observable artifact: pixels in the written PNG, --json contents, stderr text.

import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

import {
	runAgentshot,
	fixtureUrl,
	makeScratchDir,
	cleanup,
	readBytes,
	pngDimensions,
	parseJson
} from './harness.mjs';

const EVAL_PAGE = fixtureUrl('eval.html');

// Handoff "Constraints for the fork": --json changes are additive only, and
// these keys already exist in 0.3.0 and must not change.
const BASELINE_JSON_KEYS = [
	'output',
	'url',
	'temporary',
	'width',
	'height',
	'fileSizeBytes',
	'durationMs',
	'mode'
];

// Guards against a vacuous pass. "Unknown option: --eval" is a non-zero exit
// that also matches /--eval/i, so it has to be ruled out explicitly.
function assertFlagExists(result) {
	assert.doesNotMatch(result.stderr, /Unknown option/, 'feature is not implemented');
}

// Minimal PNG reader, used to sample one pixel of a written screenshot so a
// test can assert on what the page actually rendered instead of on what the
// CLI claims. Dependency-free (node:zlib only) and independent of src/, of the
// CLI's own dimension helpers, and of the harness.
function decodePng(buffer) {
	assert.ok(
		buffer.length > 24 && buffer.toString('ascii', 1, 4) === 'PNG',
		'not a PNG file'
	);

	let offset = 8;
	let header = null;
	const idat = [];

	while (offset + 12 <= buffer.length) {
		const length = buffer.readUInt32BE(offset);
		const type = buffer.toString('ascii', offset + 4, offset + 8);

		if (type === 'IHDR') {
			header = {
				width: buffer.readUInt32BE(offset + 8),
				height: buffer.readUInt32BE(offset + 12),
				depth: buffer[offset + 16],
				colorType: buffer[offset + 17],
				interlace: buffer[offset + 20]
			};
		} else if (type === 'IDAT') {
			idat.push(buffer.subarray(offset + 8, offset + 8 + length));
		}

		offset += 12 + length;
	}

	assert.ok(header, 'no IHDR chunk');
	assert.equal(header.depth, 8, 'only 8-bit PNGs are supported by this reader');
	assert.equal(header.interlace, 0, 'interlaced PNGs are not supported by this reader');

	const channels = header.colorType === 6 ? 4 : header.colorType === 2 ? 3 : 1;
	const raw = inflateSync(Buffer.concat(idat));
	const stride = header.width * channels;
	const pixels = Buffer.alloc(header.height * stride);
	let cursor = 0;

	for (let y = 0; y < header.height; y += 1) {
		const filter = raw[cursor];
		cursor += 1;
		const scanline = raw.subarray(cursor, cursor + stride);
		cursor += stride;
		const current = pixels.subarray(y * stride, (y + 1) * stride);
		const previous = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);

		for (let x = 0; x < stride; x += 1) {
			const a = x >= channels ? current[x - channels] : 0;
			const b = previous[x];
			const c = x >= channels ? previous[x - channels] : 0;
			let value = scanline[x];

			if (filter === 1) {
				value = (value + a) & 0xff;
			} else if (filter === 2) {
				value = (value + b) & 0xff;
			} else if (filter === 3) {
				value = (value + ((a + b) >> 1)) & 0xff;
			} else if (filter === 4) {
				const p = a + b - c;
				const pa = Math.abs(p - a);
				const pb = Math.abs(p - b);
				const pc = Math.abs(p - c);
				value = (value + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
			}

			current[x] = value;
		}
	}

	return {
		width: header.width,
		height: header.height,
		at(x, y) {
			const index = y * stride + x * channels;

			return [pixels[index], pixels[index + 1], pixels[index + 2]];
		}
	};
}

// Colours used by test/fixtures/eval.html. Compared with a small tolerance so
// a colour-profile round trip cannot make an otherwise correct run fail.
function assertPixelNear(image, x, y, expected, tolerance = 4) {
	const actual = image.at(x, y);

	for (let channel = 0; channel < 3; channel += 1) {
		assert.ok(
			Math.abs(actual[channel] - expected[channel]) <= tolerance,
			`pixel at (${x}, ${y}) was rgb(${actual.join(', ')}), expected about rgb(${expected.join(', ')})`
		);
	}
}

const BLACK = [0, 0, 0];
const GREEN = [0, 255, 0];
const RED = [255, 0, 0];
const BLUE = [0, 0, 255];
const PROBE_RED = [170, 0, 0];
const PROBE_GREEN = [0, 170, 0];

// --eval-file subject. The handoff (issue 2) says this is the important half of
// the flag: "real test scripts are 1-5 KB with nested quotes and do not survive
// shell inlining". Nested quotes, a multi-line template literal and filler
// comments make the round trip through a file observable: the script throws (or
// paints the wrong colour) if any of it was mangled.
const SETUP_SOURCE = `// setup.js — realistic multi-KB capture setup script.
const label = "agent's state";
const note = 'say "hi" to the agent';
const raw = '{"status":"ok","label":"agent\\'s state","nested":{"quote":"double"}}';
const parsed = JSON.parse(raw);
const message = \`line one
line "two" with 'quotes'
line three\`;
const lines = message.split('\\n');

if (parsed.status !== 'ok') {
	throw new Error('setup.js: JSON.parse of the nested-quote payload failed');
}

if (parsed.label !== label) {
	throw new Error('setup.js: the apostrophe payload did not survive');
}

if (lines.length !== 3 || lines[1].indexOf('"two"') === -1) {
	throw new Error('setup.js: the multi-line template literal did not survive');
}

const banner = document.getElementById('banner');
banner.style.background = '#00ff00';
banner.textContent = label + ' / ' + note;
window.__setupRan = { label: label, lines: lines.length };
`;

// Padding, so the file is genuinely multi-KB rather than a toy script.
const SETUP_FILLER = Array.from(
	{ length: 60 },
	(_, index) =>
		`// filler line ${index}: the handoff asks for 1-5 KB scripts, so this one is deliberately long.`
).join('\n');

const SETUP_JS = `${SETUP_SOURCE}\n${SETUP_FILLER}\n`;

// --init-script subject. The page reads __INIT_SEED__ while it is parsing, so a
// value that is only applied after load leaves the probe red.
const INIT_SEED_JS = `// Seed applied before any page script runs (page.addInitScript).\nwindow.__INIT_SEED__ = { marker: 'pre-page-script', value: 42 };\n`;

function firstJsonObject(text) {
	const parsed = parseJson(text);

	return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
}

// True when the output claims a screenshot was taken (width/height are only
// present in the success payload).
function claimsCapture(text) {
	const parsed = firstJsonObject(text);

	return Boolean(parsed && typeof parsed.width === 'number' && typeof parsed.height === 'number');
}

describe('agentshot --eval / --eval-file / --init-script', () => {
	let dir;
	let setupFile;
	let initFile;

	before(async () => {
		dir = await makeScratchDir();
		setupFile = join(dir, 'setup.js');
		initFile = join(dir, 'seed.js');
		await writeFile(setupFile, SETUP_JS, 'utf8');
		await writeFile(initFile, INIT_SEED_JS, 'utf8');
	});

	after(async () => {
		await cleanup(dir);
	});

	it('applies --eval after navigation and before capture, visibly in the PNG', async () => {
		// Handoff issue 2: "--eval JS — evaluate in the page after navigation ...
		// before capture". A mutation that only happened after the screenshot would
		// leave the banner black.
		const output = `${dir}/eval-banner.png`;

		const result = await runAgentshot([
			EVAL_PAGE,
			output,
			'--eval',
			"document.getElementById('banner').style.background = '#00ff00';",
			'--selector',
			'#banner',
			'--device-scale-factor',
			'1'
		]);

		assertFlagExists(result);
		assert.equal(result.code, 0, `expected exit 0, got ${result.code}\n${result.stderr}`);

		const image = decodePng(await readBytes(output));
		assert.deepEqual(
			{ width: image.width, height: image.height },
			{ width: 200, height: 120 },
			'--selector #banner box changed'
		);
		assertPixelNear(image, 100, 100, GREEN);
	});

	it('leaves the page untouched without --eval, so the test above is meaningful', async () => {
		const output = `${dir}/no-eval-banner.png`;

		const result = await runAgentshot([
			EVAL_PAGE,
			output,
			'--selector',
			'#banner',
			'--device-scale-factor',
			'1'
		]);

		assert.equal(result.code, 0, result.stderr);

		const image = decodePng(await readBytes(output));
		assertPixelNear(image, 100, 100, BLACK);
	});

	it('runs repeated --eval flags in the order given', async () => {
		// Handoff issue 2: "Repeatable, executed in order." Each --mark() call
		// paints the next cell of #order-strip, so the rendered strip is a direct
		// read-out of execution order: red, green, blue left to right.
		const output = `${dir}/eval-order.png`;

		const result = await runAgentshot([
			EVAL_PAGE,
			output,
			'--eval',
			"window.__mark('A')",
			'--eval',
			"window.__mark('B')",
			'--eval',
			"window.__mark('C')",
			'--selector',
			'#order-strip',
			'--device-scale-factor',
			'1'
		]);

		assertFlagExists(result);
		assert.equal(result.code, 0, `expected exit 0, got ${result.code}\n${result.stderr}`);

		const image = decodePng(await readBytes(output));
		assert.deepEqual({ width: image.width, height: image.height }, { width: 240, height: 80 });
		assertPixelNear(image, 40, 40, RED, 8);
		assertPixelNear(image, 120, 40, GREEN, 8);
		assertPixelNear(image, 200, 40, BLUE, 8);
	});

	it('runs --eval after --wait-for, on the element the wait found', async () => {
		// Handoff issue 2: "--eval ... after navigation/--wait-for/--wait, before
		// capture". #late-created only exists after 1400 ms, so an --eval that ran
		// before the wait threw (exit != 0) and one that ran after the screenshot
		// left it white.
		const output = `${dir}/eval-after-wait-for.png`;

		const result = await runAgentshot([
			EVAL_PAGE,
			output,
			'--wait-for',
			'#late-created',
			'--timeout',
			'8000',
			'--eval',
			"document.getElementById('late-created').style.background = '#00ff00';",
			'--selector',
			'#late-created',
			'--device-scale-factor',
			'1'
		]);

		assertFlagExists(result);
		assert.equal(result.code, 0, `expected exit 0, got ${result.code}\n${result.stderr}`);

		const image = decodePng(await readBytes(output));
		assert.deepEqual({ width: image.width, height: image.height }, { width: 100, height: 100 });
		assertPixelNear(image, 50, 50, GREEN);
	});

	it('reads a multi-KB script with nested quotes from --eval-file', async () => {
		// The handoff's own acceptance pair:
		//   agentshot file://app.html out.png --eval-file setup.js --eval "document.title"
		//   -> exit 0
		assert.ok(SETUP_JS.length > 2000, 'the fixture script must really be multi-KB');

		const output = `${dir}/eval-file-banner.png`;

		const result = await runAgentshot([
			EVAL_PAGE,
			output,
			'--eval-file',
			setupFile,
			'--eval',
			'document.title',
			'--selector',
			'#banner',
			'--device-scale-factor',
			'1'
		]);

		assertFlagExists(result);
		assert.equal(result.code, 0, `expected exit 0, got ${result.code}\n${result.stderr}`);

		const image = decodePng(await readBytes(output));
		assertPixelNear(image, 100, 100, GREEN);
	});

	it('injects --init-script before page scripts run', async () => {
		// Handoff issue 2: "--init-script FILE — injected before page scripts run".
		// eval.html decides its probe colour at parse time from window.__INIT_SEED__,
		// so green proves the seed was present before the page parsed; red proves it
		// was applied too late (or not at all).
		const output = `${dir}/init-script-probe.png`;

		const result = await runAgentshot([
			EVAL_PAGE,
			output,
			'--init-script',
			initFile,
			'--selector',
			'#init-probe',
			'--device-scale-factor',
			'1'
		]);

		assertFlagExists(result);
		assert.equal(result.code, 0, `expected exit 0, got ${result.code}\n${result.stderr}`);

		const image = decodePng(await readBytes(output));
		assertPixelNear(image, 50, 50, PROBE_GREEN);
	});

	it('leaves the init probe red without --init-script, so the test above is meaningful', async () => {
		const output = `${dir}/no-init-probe.png`;

		const result = await runAgentshot([
			EVAL_PAGE,
			output,
			'--selector',
			'#init-probe',
			'--device-scale-factor',
			'1'
		]);

		assert.equal(result.code, 0, result.stderr);

		const image = decodePng(await readBytes(output));
		assertPixelNear(image, 50, 50, PROBE_RED);
	});

	it('fails with a clear stderr naming --eval when the script throws', async () => {
		// The handoff's acceptance pair, second half:
		//   agentshot file://app.html out.png --eval "throw new Error('boom')"
		//   -> exit != 0, clear stderr
		const output = `${dir}/eval-throws.png`;

		const result = await runAgentshot([EVAL_PAGE, output, '--eval', "throw new Error('boom')"]);

		assertFlagExists(result);
		assert.notEqual(result.code, 0, 'a throwing --eval must not exit 0');
		assert.match(result.stderr, /--eval/, `stderr must name the failing flag, got: ${result.stderr}`);
		assert.match(result.stderr, /boom/, `stderr must carry the script error, got: ${result.stderr}`);
		assert.doesNotMatch(
			result.stdout,
			/Captured \d/,
			'a failed eval must not be reported as a successful capture'
		);
		assert.equal(claimsCapture(result.stdout), false, 'stdout claims a screenshot was written');
	});

	it('reports a machine-readable eval error with --json and no false success', async () => {
		const output = `${dir}/eval-throws-json.png`;

		const result = await runAgentshot([
			EVAL_PAGE,
			output,
			'--eval',
			"throw new Error('boom')",
			'--json'
		]);

		assertFlagExists(result);
		assert.notEqual(result.code, 0);

		const payload = firstJsonObject(result.stdout) ?? firstJsonObject(result.stderr);
		assert.ok(
			payload,
			`--json must print a machine-readable error, got stdout=${JSON.stringify(result.stdout)} stderr=${JSON.stringify(result.stderr)}`
		);
		assert.ok(payload.error, `the --json payload needs an error field, got keys ${Object.keys(payload)}`);
		assert.equal(claimsCapture(result.stdout), false, 'stdout claims a screenshot was written');
		assert.equal(claimsCapture(result.stderr), false, 'stderr claims a screenshot was written');
	});

	it('names --eval-file when the script file cannot be read', async () => {
		const output = `${dir}/eval-file-missing.png`;

		const result = await runAgentshot([
			EVAL_PAGE,
			output,
			'--eval-file',
			join(dir, 'does-not-exist.js')
		]);

		assertFlagExists(result);
		assert.notEqual(result.code, 0, 'an unreadable --eval-file must not exit 0');
		assert.match(
			result.stderr,
			/--eval-file/,
			`stderr must name --eval-file, got: ${result.stderr}`
		);
	});

	it('keeps the existing --json keys when injection flags are used', async () => {
		// Handoff "Constraints for the fork": --json changes are additive only.
		const output = `${dir}/eval-json.png`;

		const result = await runAgentshot([
			EVAL_PAGE,
			output,
			'--eval',
			"document.getElementById('banner').style.background = '#00ff00';",
			'--selector',
			'#banner',
			'--device-scale-factor',
			'1',
			'--json'
		]);

		assertFlagExists(result);
		assert.equal(result.code, 0, result.stderr);

		const json = parseJson(result.stdout);
		assert.ok(json, `--json produced no parseable output: ${result.stdout}`);

		for (const key of BASELINE_JSON_KEYS) {
			assert.ok(key in json, `--json lost the existing key ${key}; got ${Object.keys(json)}`);
		}

		assert.equal(json.width, 200);
		assert.equal(json.height, 120);
	});
});

describe('agentshot --wait-for-function', () => {
	let dir;

	before(async () => {
		dir = await makeScratchDir();
	});

	after(async () => {
		await cleanup(dir);
	});

	it('polls a JS expression instead of relying on a magic --wait', async () => {
		// Handoff issue 6: "--wait-for-function EXPR — poll until truthy ... replacing
		// magic ms waits for app-level readiness". eval.html reveals #late only after
		// 1200 ms, so the control run below (a 600 ms budget, no wait-for-function)
		// cannot capture it, while polling can.
		const output = `${dir}/wait-for-function.png`;

		const result = await runAgentshot([
			EVAL_PAGE,
			output,
			'--wait-for-function',
			'window.__lateReady',
			'--timeout',
			'8000',
			'--selector',
			'#late',
			'--device-scale-factor',
			'1',
			'--json'
		]);

		assertFlagExists(result);
		assert.equal(result.code, 0, `expected exit 0, got ${result.code}\n${result.stderr}`);

		const image = decodePng(await readBytes(output));
		assert.deepEqual({ width: image.width, height: image.height }, { width: 120, height: 80 });
		assertPixelNear(image, 60, 40, RED);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);

		for (const key of BASELINE_JSON_KEYS) {
			assert.ok(key in json, `--json lost the existing key ${key}; got ${Object.keys(json)}`);
		}
	});

	it('fails on a 600 ms budget without --wait-for-function, so the test above is meaningful', async () => {
		const output = `${dir}/no-wait-for-function.png`;

		const result = await runAgentshot([
			EVAL_PAGE,
			output,
			'--selector',
			'#late',
			'--timeout',
			'600',
			'--device-scale-factor',
			'1'
		]);

		assert.notEqual(result.code, 0, 'the hidden #late element should not be capturable in 600 ms');
	});

	it('fails on --timeout instead of hanging when the expression never becomes true', async () => {
		const output = `${dir}/wait-for-never.png`;
		const startedAt = Date.now();

		const result = await runAgentshot([
			EVAL_PAGE,
			output,
			'--wait-for-function',
			'window.__neverTrue',
			'--timeout',
			'1000',
			'--device-scale-factor',
			'1'
		]);

		const elapsedMs = Date.now() - startedAt;

		assertFlagExists(result);
		assert.notEqual(result.code, 0, 'a never-true expression must not exit 0');
		assert.match(
			result.stderr,
			/timed? ?out|timeout/i,
			`stderr should report the timeout, got: ${result.stderr}`
		);
		assert.ok(
			elapsedMs < 10_000,
			`--wait-for-function must be bounded by --timeout, but the run took ${elapsedMs} ms`
		);
	});
});