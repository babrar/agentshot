// Feature: arbitrary-rect crop (`--clip X,Y,W,H`) — handoff issue 1.
//
// Every test below is transcribed from a requirement the handoff states, not
// from what the implementation happens to do.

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

describe('agentshot --clip', () => {
	let dir;

	before(async () => {
		dir = await makeScratchDir();
	});

	after(async () => {
		await cleanup(dir);
	});

	it('crops a 200x30 region relative to the selector element box', async () => {
		// The handoff's stated acceptance criterion, verbatim:
		//   agentshot "$URL" out.png --selector "#status" --clip 0,0,200,30 \
		//     --device-scale-factor 1 --json
		//   -> PNG is 200x30; --json width/height == 200/30 and includes the clip
		const output = `${dir}/status-clip.png`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--selector',
			'#status',
			'--clip',
			'0,0,200,30',
			'--device-scale-factor',
			'1',
			'--json'
		]);

		assert.equal(result.code, 0, `expected exit 0, got ${result.code}\n${result.stderr}`);

		const dimensions = pngDimensions(await readBytes(output));
		assert.deepEqual(dimensions, { width: 200, height: 30 });

		const json = parseJson(result.stdout);
		assert.ok(json, `--json produced no parseable output: ${result.stdout}`);
		assert.equal(json.width, 200);
		assert.equal(json.height, 30);

		// Element-relative origin: #status sits at document (40,600), and a clip
		// of 0,0 is measured from the element's own top-left corner.
		assert.deepEqual(
			{ x: json.clip.x, y: json.clip.y },
			{ x: 40, y: 600 },
			'--clip with --selector must be measured from the element box'
		);
	});

	it('reports the effective clip it used in --json', async () => {
		const output = `${dir}/status-clip-reported.png`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--selector',
			'#status',
			'--clip',
			'10,5,120,20',
			'--device-scale-factor',
			'1',
			'--json'
		]);

		assert.equal(result.code, 0, result.stderr);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);
		assert.ok(json.clip, `--json must report the effective clip; got keys ${Object.keys(json)}`);

		// The reported clip is the EFFECTIVE one, in page coordinates — not the
		// raw numbers that were passed. layout.html puts #status at document
		// (40,600), so an element-relative offset of (10,5) resolves to (50,605).
		// Reporting page coordinates is what lets a caller correlate the crop
		// with the rest of the page.
		assert.deepEqual(
			{ x: json.clip.x, y: json.clip.y, width: json.clip.width, height: json.clip.height },
			{ x: 50, y: 605, width: 120, height: 20 }
		);
	});

	it('crops an absolute page region with no selector', async () => {
		// layout.html places a full-width orange band at document y=2000, height 100.
		const output = `${dir}/below-fold.png`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--clip',
			'0,2000,400,100',
			'--device-scale-factor',
			'1',
			'--json'
		]);

		assert.equal(result.code, 0, result.stderr);
		assert.deepEqual(pngDimensions(await readBytes(output)), { width: 400, height: 100 });
	});

	it('intersects --clip with --from/--to instead of overwriting it', async () => {
		// Vertical band 1900..2050 intersected with clip 2000..2100 x 0..400
		// must yield y 2000..2050 (height 50), width 400 — not 2000..2100.
		const output = `${dir}/intersect.png`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--from',
			'1900',
			'--to',
			'2050',
			'--clip',
			'0,2000,400,100',
			'--device-scale-factor',
			'1',
			'--json'
		]);

		assert.equal(result.code, 0, result.stderr);
		assert.deepEqual(pngDimensions(await readBytes(output)), { width: 400, height: 50 });
	});

	it('clamps a clip that runs past the page edge', async () => {
		// Page is ~2900px tall; asking for 3000px starting at y=2800 must clamp
		// rather than fail, because part of the region really exists.
		const output = `${dir}/clamped.png`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--clip',
			'0,2800,400,3000',
			'--device-scale-factor',
			'1',
			'--json'
		]);

		assert.equal(result.code, 0, result.stderr);

		const dimensions = pngDimensions(await readBytes(output));
		assert.ok(dimensions, 'no PNG written');
		assert.ok(
			dimensions.height < 3000,
			`expected the clip to be clamped below 3000px tall, got ${dimensions.height}`
		);
		assert.ok(dimensions.height > 0);
	});

	it('fails clearly, and writes nothing, when the clip is entirely off the page', async () => {
		// The handoff is explicit: "If the clip is empty after clamping, fail with
		// a clear error (do not silently write a 1px PNG)."
		const output = `${dir}/off-page.png`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--clip',
			'0,99999,100,100',
			'--device-scale-factor',
			'1'
		]);

		assert.notEqual(result.code, 0, 'expected a non-zero exit for an empty clip');
		assert.equal(existsSync(output), false, `wrote a file for an empty clip: ${output}`);
		// Guard against a vacuous pass: "Unknown option: --clip" also matches
		// /clip/i and also exits non-zero, so rule the unimplemented path out.
		assert.doesNotMatch(result.stderr, /Unknown option/, 'feature is not implemented');
		assert.match(
			result.stderr,
			/empty/i,
			`stderr should explain the clip is empty, got: ${result.stderr}`
		);
	});

	it('rejects a malformed --clip value', async () => {
		const output = `${dir}/malformed.png`;

		const result = await runAgentshot([LAYOUT, output, '--clip', '10,20,30']);

		assert.notEqual(result.code, 0);
		assert.doesNotMatch(result.stderr, /Unknown option/, 'feature is not implemented');
		assert.match(
			result.stderr,
			/--clip.*X,Y,W,H/i,
			`stderr should state the expected --clip shape, got: ${result.stderr}`
		);
	});
});