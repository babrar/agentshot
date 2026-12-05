// Feature: downscale advisory — handoff issue 4, as revised by the operator:
//   - default threshold is 1024 device px on the long edge (the old 1568 never
//     fired in the DSF-1 configuration agents actually use, so 13px text passed
//     silently);
//   - when the written image's long edge EXCEEDS the threshold (strictly
//     greater), print to stderr a note that the image may be downscaled before
//     the model sees it. ADVISORY ONLY: agentshot never resizes — measured
//     prototype resizes made files bigger (40KB -> 53KB pure-JS, -> 112KB via
//     canvas PNG), so the tool warns instead;
//   - `--note-above-dim N` moves the threshold (positive integer, anything else is
//     rejected with a clear message);
//   - `--json` reports `downscaleAdvisory: true|false` (boolean only);
//   - `--quiet-notes` suppresses the note (agents need an escape hatch for CI);
//   - the note itself must name --note-above-dim and --quiet-notes so the flag is
//     discoverable at the moment it is needed.
//
// Fixture: test/fixtures/layout.html. The default --device-scale-factor 2
// doubles dimensions, so a 1280px viewport already yields a 2560px-wide
// capture — over the 1024 threshold without needing a giant page.
// Small captures here use --selector "#status" (260x40 at DSF 1).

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

	it('notes a possible downscale when the long edge exceeds the 1024 default', async () => {
		// Default DSF 2 on layout.html: 1280 CSS px wide -> 2560 device px,
		// long edge 2560 > 1024.
		const output = `${dir}/large.png`;

		const result = await runAgentshot([LAYOUT, output, '--json']);

		// Guard: today "Unknown option: --json" is fine (--json exists), but if
		// this test grows a new flag the guard keeps it honest.
		assert.doesNotMatch(result.stderr, /Unknown option/, 'feature is not implemented');

		assert.equal(result.code, 0, result.stderr);

		const dimensions = pngDimensions(await readBytes(output));
		assert.ok(dimensions, 'no PNG written');
		// Advisory only: the advisory must NOT resize. The written file keeps
		// its full 2560px width — this assertion is the no-resize guarantee.
		assert.equal(dimensions.width, 2560, `precondition: capture must be 2560px wide, got ${dimensions.width}`);

		assert.match(
			result.stderr,
			/downscale/i,
			`stderr must carry the downscale note for a ${dimensions.width}px capture, got: ${result.stderr}`
		);

		// The note is the discovery moment for the escape hatches, so it must
		// name both --note-above-dim (the threshold knob) and --quiet-notes.
		assert.match(
			result.stderr,
			/--note-above-dim/,
			`the downscale note must name --note-above-dim, got: ${result.stderr}`
		);
		assert.match(
			result.stderr,
			/--quiet-notes/,
			`the downscale note must name --quiet-notes, got: ${result.stderr}`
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
		// #status at DSF 1 is 260x40 — long edge 260, far below 1024.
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

	it('treats a long edge of exactly 1024 as within the threshold', async () => {
		// "exceeds the threshold" is strict: a 1024x200 viewport at DSF 1 gives a
		// 1024 device px long edge exactly -> no advisory. --no-full-page keeps
		// the capture to the viewport so page height cannot exceed it either.
		const output = `${dir}/exact-threshold.png`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--no-full-page',
			'--viewport',
			'1024x200',
			'--device-scale-factor',
			'1',
			'--json'
		]);

		assert.equal(result.code, 0, result.stderr);

		const dimensions = pngDimensions(await readBytes(output));
		assert.deepEqual(dimensions, { width: 1024, height: 200 }, 'precondition: capture must be exactly 1024 wide');

		assert.doesNotMatch(
			result.stderr,
			/downscale/i,
			`a 1024px long edge does not "exceed" 1024, got: ${result.stderr}`
		);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);
		assert.equal(json.downscaleAdvisory, false);
	});

	it('warns on a long edge of exactly 1025, one pixel over the threshold', async () => {
		// The strict-boundary partner: 1025x200 at DSF 1 -> long edge 1025 > 1024.
		// Paired with the exactly-1024 case this pins > vs >= on both sides.
		const output = `${dir}/over-threshold.png`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--no-full-page',
			'--viewport',
			'1025x200',
			'--device-scale-factor',
			'1',
			'--json'
		]);

		assert.equal(result.code, 0, result.stderr);

		const dimensions = pngDimensions(await readBytes(output));
		assert.deepEqual(dimensions, { width: 1025, height: 200 }, 'precondition: capture must be exactly 1025 wide');

		assert.match(
			result.stderr,
			/downscale/i,
			`a 1025px long edge exceeds 1024, so the advisory must fire, got: ${result.stderr}`
		);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);
		assert.equal(json.downscaleAdvisory, true);
	});

	it('--note-above-dim raises the threshold and silences a 2560px capture at 4000', async () => {
		// Viewport-only capture at DSF 2: 1280x900 CSS -> 2560x1800 device, so
		// the long edge is 2560. Default threshold: advisory fires (asserted by
		// the run without --note-above-dim). --note-above-dim 4000 must silence it, proving the
		// flag moves the threshold UP. The PNG must still be the full 2560px —
		// raising the threshold is advisory, never a resize.
		const large = `${dir}/nad-large.png`;

		const baseline = await runAgentshot([
			LAYOUT,
			large,
			'--no-full-page',
			'--device-scale-factor',
			'2',
			'--json'
		]);
		assert.equal(baseline.code, 0, baseline.stderr);
		assert.match(baseline.stderr, /downscale/i, `precondition: 2560px must warn by default, got: ${baseline.stderr}`);

		const raised = `${dir}/nad-raised.png`;
		const result = await runAgentshot([
			LAYOUT,
			raised,
			'--no-full-page',
			'--device-scale-factor',
			'2',
			'--note-above-dim',
			'4000',
			'--json'
		]);

		assert.doesNotMatch(result.stderr, /Unknown option/, '--note-above-dim must be implemented');
		assert.equal(result.code, 0, result.stderr);

		const dimensions = pngDimensions(await readBytes(raised));
		assert.deepEqual(dimensions, { width: 2560, height: 1800 }, 'advisory must not resize the image');

		assert.doesNotMatch(
			result.stderr,
			/downscale/i,
			`--note-above-dim 4000 must silence a 2560px capture, got: ${result.stderr}`
		);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);
		assert.equal(json.downscaleAdvisory, false);
	});

	it('--note-above-dim lowers the threshold and warns on a 260px capture at 200', async () => {
		// #status at DSF 1 is 260x40 — silent under the 1024 default (pinned by
		// the 'stays silent' test above), but 260 > 200, so --note-above-dim 200 must
		// make the advisory fire. The same capture therefore proves the flag
		// moves the threshold in BOTH directions.
		const output = `${dir}/nad-small.png`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--selector',
			'#status',
			'--device-scale-factor',
			'1',
			'--note-above-dim',
			'200',
			'--json'
		]);

		assert.doesNotMatch(result.stderr, /Unknown option/, '--note-above-dim must be implemented');
		assert.equal(result.code, 0, result.stderr);

		const dimensions = pngDimensions(await readBytes(output));
		assert.deepEqual(dimensions, { width: 260, height: 40 }, 'precondition: #status must capture at 260x40');

		assert.match(
			result.stderr,
			/downscale/i,
			`--note-above-dim 200 must warn on a 260px capture, got: ${result.stderr}`
		);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);
		assert.equal(json.downscaleAdvisory, true);
	});

	it('rejects a --note-above-dim value that is not a positive integer', async () => {
		// 0, a fraction, and non-numeric input must all fail with a message that
		// names the flag — an agent must know exactly which knob to fix.
		for (const bad of ['0', '-5', '1.5', 'abc']) {
			const output = `${dir}/nad-bad-${bad.replace(/[^a-z0-9]/gi, '_')}.png`;
			const result = await runAgentshot([LAYOUT, output, '--note-above-dim', bad]);

			assert.notEqual(result.code, 0, `--note-above-dim ${bad} must be rejected`);
			assert.doesNotMatch(result.stderr, /Unknown option/, '--note-above-dim must be implemented');
			assert.match(
				result.stderr,
				/--note-above-dim.*positive integer/i,
				`--note-above-dim ${bad} must fail with a clear message, got: ${result.stderr}`
			);
		}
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