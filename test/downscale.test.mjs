// Feature: downscale advisory — handoff issue 4 (minus the descoped --max-dim).
//
// Requirement under test (HANDOFF-agentshot.md, issue 4, as revised by the
// operator):
//   - when the written image's long edge EXCEEDS the threshold (decided: 1568,
//     the handoff's 1024 was rejected), print to stderr a note that the image
//     may be downscaled before the model sees it;
//   - `--json` gains `downscaleAdvisory: true|false`;
//   - `--quiet-notes` suppresses the note (agents need an escape hatch for CI);
//   - the forced-resize `--max-dim` flag was DESCOPED — nothing here tests it.
//
// Fixture: test/fixtures/layout.html. The default --device-scale-factor 2
// doubles dimensions, so a 1280px viewport already yields a 2560px-wide
// capture — over the 1568 threshold without needing a giant page.
// NOTE: --clip is another agent's in-flight feature and is NOT in dist, so
// small captures here use --selector "#status" (260x40 at DSF 1) instead.

import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';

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

describe('agentshot downscale advisory', () => {
	let dir;

	before(async () => {
		dir = await makeScratchDir();
	});

	after(async () => {
		await cleanup(dir);
	});

	it('notes a possible downscale when the long edge exceeds 1568', async () => {
		// Default DSF 2 on layout.html: 1280 CSS px wide -> 2560 device px,
		// long edge 2560 > 1568.
		const output = `${dir}/large.png`;

		const result = await runAgentshot([LAYOUT, output, '--json']);

		// Guard: today "Unknown option: --json" is fine (--json exists), but if
		// this test grows a new flag the guard keeps it honest.
		assert.doesNotMatch(result.stderr, /Unknown option/, 'feature is not implemented');

		assert.equal(result.code, 0, result.stderr);

		const dimensions = pngDimensions(await readBytes(output));
		assert.ok(dimensions, 'no PNG written');
		assert.equal(dimensions.width, 2560, `precondition: capture must be 2560px wide, got ${dimensions.width}`);

		assert.match(
			result.stderr,
			/downscale/i,
			`stderr must carry the downscale note for a ${dimensions.width}px capture, got: ${result.stderr}`
		);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);
		assert.equal(
			json.downscaleAdvisory,
			true,
			`--json must report downscaleAdvisory:true, got ${JSON.stringify(json.downscaleAdvisory)}`
		);
	});

	it('stays silent for a capture well under the threshold', async () => {
		// #status at DSF 1 is 260x40 — long edge 260, far below 1568.
		const output = `${dir}/small.png`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--selector',
			'#status',
			'--device-scale-factor',
			'1',
			'--json'
		]);

		assert.equal(result.code, 0, result.stderr);

		const dimensions = pngDimensions(await readBytes(output));
		assert.deepEqual(dimensions, { width: 260, height: 40 });

		assert.doesNotMatch(
			result.stderr,
			/downscale/i,
			`a 260px capture must not trigger the advisory, got: ${result.stderr}`
		);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);
		assert.equal(
			json.downscaleAdvisory,
			false,
			`--json must report downscaleAdvisory:false, got ${JSON.stringify(json.downscaleAdvisory)}`
		);
	});

	it('treats a long edge of exactly 1568 as within the threshold', async () => {
		// "exceeds the threshold" is strict: 784 CSS px at DSF 2 = 1568 device
		// px exactly -> no advisory. --no-full-page keeps the capture to the
		// 784x700 viewport so height cannot exceed the threshold either.
		const output = `${dir}/exact-threshold.png`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--no-full-page',
			'--viewport',
			'784x700',
			'--json'
		]);

		assert.equal(result.code, 0, result.stderr);

		const dimensions = pngDimensions(await readBytes(output));
		assert.deepEqual(dimensions, { width: 1568, height: 1400 }, 'precondition: capture must be exactly 1568 wide');

		assert.doesNotMatch(
			result.stderr,
			/downscale/i,
			`a 1568px long edge does not "exceed" 1568, got: ${result.stderr}`
		);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);
		assert.equal(json.downscaleAdvisory, false);
	});

	it('--quiet-notes suppresses the note', async () => {
		// Issue 4: "Suppress with --quiet-notes (agents need an escape hatch
		// for CI)."
		const output = `${dir}/large-quiet.png`;

		const result = await runAgentshot([LAYOUT, output, '--json', '--quiet-notes']);

		// Without this guard the test is vacuous: "Unknown option: --quiet-notes"
		// alone would explain any failure.
		assert.doesNotMatch(result.stderr, /Unknown option/, 'feature is not implemented');

		assert.equal(result.code, 0, result.stderr);
		assert.ok(pngDimensions(await readBytes(output)), 'screenshot must still be written');

		assert.doesNotMatch(
			result.stderr,
			/downscale/i,
			`--quiet-notes must suppress the advisory, got: ${result.stderr}`
		);
	});
});