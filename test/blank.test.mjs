// Feature: blank / near-blank capture detection — handoff issue 5.
//
// Requirement under test (HANDOFF-agentshot.md, issue 5, verbatim acceptance):
//   "Capturing a visibility:hidden or fully transparent element warns;
//   capturing a normal page does not."
// Plus the stated behavior details (as decided by the operator):
//   - if the written image is uniform/single-colour or fully transparent:
//     stderr warning + `--json { blank: true }`;
//   - ON BY DEFAULT, silenced by `--allow-blank` (which suppresses the
//     warning; this test only pins that the warning goes away);
//   - existing --json keys keep working.
//
// Fixture: test/fixtures/layout.html provides #hidden (visibility:hidden),
// #transparent (transparent background over the white body), #covered (solid
// #covered element completely hidden under the opaque black #cover-sheet —
// deterministic because #cover-sheet paints above it: later in DOM order, both
// position:absolute, no z-index) and #busy (real varied content).
//
// Assumption (flagged for review): for non-blank captures `--json` reports
// `blank: false` explicitly, mirroring `blank: true`. The handoff only pins
// the true case; the false case is pinned here so the negative test cannot
// pass vacuously before the feature exists.

import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';
import { existsSync } from 'node:fs';

import {
	runAgentshot,
	fixtureUrl,
	makeScratchDir,
	cleanup,
	readBytes,
	pngDimensions,
	parseJson
} from './harness.mjs';

const LAYOUT = fixtureUrl('layout.html');

async function captureSelector(dir, name, selector, extraArgs = []) {
	const output = `${dir}/${name}.png`;

	const result = await runAgentshot([
		LAYOUT,
		output,
		'--selector',
		selector,
		'--device-scale-factor',
		'1',
		'--json',
		...extraArgs
	]);

	return { output, result };
}

describe('agentshot blank detection', () => {
	let dir;

	before(async () => {
		dir = await makeScratchDir();
	});

	after(async () => {
		await cleanup(dir);
	});

	it('warns and reports blank:true for a fully transparent element', async () => {
		// Issue 5 acceptance: "Capturing a ... fully transparent element warns."
		// #transparent paints nothing, so the capture is the uniform white body
		// background: a single-colour image.
		const { output, result } = await captureSelector(dir, 'blank-transparent', '#transparent');

		assert.equal(result.code, 0, `capture must succeed, got ${result.code}\n${result.stderr}`);
		assert.deepEqual(pngDimensions(await readBytes(output)), { width: 200, height: 100 });

		assert.match(
			result.stderr,
			/blank/i,
			`stderr must warn about the blank capture, got: ${result.stderr}`
		);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);
		assert.equal(json.blank, true, `--json must report blank:true, got ${JSON.stringify(json.blank)}`);
	});

	it('warns and reports blank:true for a visibility:hidden element', async () => {
		// Issue 5 acceptance names visibility:hidden explicitly. NOTE: today the
		// CLI refuses to capture #hidden at all (computeSelectorClip waits for
		// state:'visible'), so this test also pins that hidden elements become
		// capturable-and-flagged instead of failing. --timeout keeps the current
		// failure fast.
		const { output, result } = await captureSelector(dir, 'blank-hidden', '#hidden', ['--timeout', '3000']);

		assert.equal(result.code, 0, `capture must succeed, got ${result.code}\n${result.stderr}`);
		assert.ok(existsSync(output), 'screenshot must be written');

		assert.match(
			result.stderr,
			/blank/i,
			`stderr must warn about the blank capture, got: ${result.stderr}`
		);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);
		assert.equal(json.blank, true, `--json must report blank:true, got ${JSON.stringify(json.blank)}`);
	});

	it('warns and reports blank:true when the element is covered by an opaque overlay', async () => {
		// Issue 5 motivation: "element covered by an overlay" is a silent
		// failure mode. #covered (uniform #eeeeee with text) is entirely under
		// the opaque black #cover-sheet, so the written pixels are uniform
		// black — deterministically blank.
		const { output, result } = await captureSelector(dir, 'blank-covered', '#covered');

		assert.equal(result.code, 0, result.stderr);
		assert.deepEqual(pngDimensions(await readBytes(output)), { width: 200, height: 100 });

		assert.match(
			result.stderr,
			/blank/i,
			`stderr must warn about the blank capture, got: ${result.stderr}`
		);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);
		assert.equal(json.blank, true, `--json must report blank:true, got ${JSON.stringify(json.blank)}`);
	});

	it('does not warn for an element with real content', async () => {
		// Issue 5 acceptance: "capturing a normal page does not [warn]."
		// #busy is a repeating red/blue gradient plus text: unmistakably not
		// uniform.
		const { output, result } = await captureSelector(dir, 'not-blank-busy', '#busy');

		assert.equal(result.code, 0, result.stderr);
		assert.deepEqual(pngDimensions(await readBytes(output)), { width: 200, height: 100 });

		assert.doesNotMatch(
			result.stderr,
			/blank/i,
			`a content-rich capture must not trigger the blank warning, got: ${result.stderr}`
		);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);
		assert.equal(json.blank, false, `--json must report blank:false, got ${JSON.stringify(json.blank)}`);

		// Additive-only back-compat.
		assert.equal(json.width, 200);
		assert.equal(json.height, 100);
		assert.equal(json.mode, 'selector');
	});

	it('--allow-blank silences the warning', async () => {
		// Issue 5: "--allow-blank silences it (legitimate for genuinely empty
		// canvases)." Capture the deterministic blank (#covered) with the flag.
		const output = `${dir}/blank-allowed.png`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--selector',
			'#covered',
			'--device-scale-factor',
			'1',
			'--json',
			'--allow-blank'
		]);

		// Without this guard the test is vacuous: "Unknown option: --allow-blank"
		// alone would explain any failure.
		assert.doesNotMatch(result.stderr, /Unknown option/, 'feature is not implemented');

		assert.equal(result.code, 0, `capture must still succeed, got ${result.code}\n${result.stderr}`);
		assert.ok(existsSync(output), 'screenshot must still be written');

		assert.doesNotMatch(
			result.stderr,
			/blank/i,
			`--allow-blank must silence the warning, got: ${result.stderr}`
		);
	});
});