// Feature under test: `--freeze` for deterministic captures of animated pages.
// HANDOFF-agentshot.md issue 6.
//
// The handoff's acceptance criterion is verbatim:
//   agentshot fixture.html a.png --freeze --wait 500   (twice)
//   -> pixel-identical PNGs
// test/fixtures/animated-freeze.html draws from a Math.random() phase offset on
// every requestAnimationFrame frame and prints the frame number as text, so an
// unfrozen page cannot produce two identical captures. The control test below
// proves that, otherwise the identity assertion would prove nothing.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it, before, after } from 'node:test';

import { runAgentshot, fixtureUrl, makeScratchDir, cleanup, readBytes, pngDimensions } from './harness.mjs';

const FREEZE_PAGE = fixtureUrl('animated-freeze.html');

// Handoff "Constraints for the fork": --json changes are additive only.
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

// Fixed geometry keeps the two runs comparable and the PNG small.
const CAPTURE_ARGS = [
	'--device-scale-factor',
	'1',
	'--width',
	'600',
	'--viewport-height',
	'400'
];

function assertFlagExists(result) {
	assert.doesNotMatch(result.stderr, /Unknown option/, 'feature is not implemented');
}

function sha256(buffer) {
	return createHash('sha256').update(buffer).digest('hex');
}

async function captureTwice(dir, stem, extraArgs) {
	const first = `${dir}/${stem}-1.png`;
	const second = `${dir}/${stem}-2.png`;

	const firstRun = await runAgentshot([FREEZE_PAGE, first, ...CAPTURE_ARGS, ...extraArgs]);
	const secondRun = await runAgentshot([FREEZE_PAGE, second, ...CAPTURE_ARGS, ...extraArgs]);

	return { first, second, firstRun, secondRun };
}

describe('agentshot --freeze', () => {
	let dir;

	before(async () => {
		dir = await makeScratchDir();
	});

	after(async () => {
		await cleanup(dir);
	});

	it('produces two different PNGs without --freeze, so the identity check means something', async () => {
		const { first, second, firstRun, secondRun } = await captureTwice(dir, 'unfrozen', ['--wait', '500']);

		assert.equal(firstRun.code, 0, firstRun.stderr);
		assert.equal(secondRun.code, 0, secondRun.stderr);

		const firstHash = sha256(await readBytes(first));
		const secondHash = sha256(await readBytes(second));

		assert.notEqual(
			firstHash,
			secondHash,
			'the animated fixture rendered identically twice; the fixture is not animating and the freeze test would prove nothing'
		);
	});

	it('produces byte-identical PNGs on two consecutive runs with --freeze', async () => {
		// Handoff issue 6 acceptance: "Two consecutive runs should then produce
		// identical PNGs." Byte equality is stronger than pixel equality and needs
		// no image decoder.
		const { first, second, firstRun, secondRun } = await captureTwice(dir, 'frozen', [
			'--freeze',
			'--wait',
			'500'
		]);

		assertFlagExists(firstRun);
		assertFlagExists(secondRun);
		assert.equal(firstRun.code, 0, `expected exit 0, got ${firstRun.code}\n${firstRun.stderr}`);
		assert.equal(secondRun.code, 0, `expected exit 0, got ${secondRun.code}\n${secondRun.stderr}`);

		const firstBytes = await readBytes(first);
		const secondBytes = await readBytes(second);

		assert.deepEqual(
			pngDimensions(firstBytes),
			pngDimensions(secondBytes),
			'the two frozen captures differ in size'
		);
		assert.equal(
			sha256(firstBytes),
			sha256(secondBytes),
			`frozen captures are not identical: ${sha256(firstBytes)} vs ${sha256(secondBytes)}`
		);
		assert.ok(firstBytes.length > 0, 'no PNG was written');
	});

	it('still resolves --wait-for-function under --freeze', async () => {
		// Handoff issue 6 wants --freeze and --wait-for-function to work together on
		// the same animated page. A freeze shim that stops requestAnimationFrame
		// before the poll starts would hang here, so the run is bounded by --timeout
		// and must still succeed. animated-freeze.html sets window.__freezeReady at
		// parse time, so this does not depend on whether the shim suppresses timers.
		const output = `${dir}/freeze-wait-for-function.png`;

		const result = await runAgentshot([
			FREEZE_PAGE,
			output,
			'--freeze',
			'--wait-for-function',
			'window.__freezeReady',
			'--timeout',
			'10000',
			...CAPTURE_ARGS
		]);

		assertFlagExists(result);
		assert.equal(result.code, 0, `expected exit 0, got ${result.code}\n${result.stderr}`);

		const bytes = await readBytes(output);
		assert.deepEqual(pngDimensions(bytes), { width: 600, height: 400 });
	});

	it('halts the rAF loop before --eval runs, so --freeze protects --eval without --wait', async () => {
		// Defect: --freeze capped rAF at 10 frames but never halted it, so with
		// the default --wait 0 the loop was still alive when --eval ran and wiped
		// the mutation before the shot. --freeze is the documented mitigation for
		// the eval-wipe hazard, so it must hold with no --wait at all.
		//
		// The mutation is only observable in the rendered PNG and Playwright has
		// no pixel API, so this compares bytes: --freeze makes the page
		// deterministic (pinned by the tests above), so the no-wait capture must
		// be byte-identical to a reference taken with a long --wait -- where the
		// frame cap provably exhausts before the eval -- and byte-different from
		// the unmutated render, where the loop's own text is on screen.
		const EVAL_TEXT = "document.getElementById('loop-text').textContent = 'EVAL SURVIVED'";
		const page = fixtureUrl('freeze-eval-loop.html');

		const reference = `${dir}/freeze-eval-reference.png`;
		const referenceRun = await runAgentshot([
			page,
			reference,
			'--freeze',
			'--wait',
			'500',
			'--eval',
			EVAL_TEXT,
			...CAPTURE_ARGS
		]);
		assert.equal(referenceRun.code, 0, referenceRun.stderr);

		const wiped = `${dir}/freeze-eval-wiped.png`;
		const wipedRun = await runAgentshot([page, wiped, '--freeze', ...CAPTURE_ARGS]);
		assert.equal(wipedRun.code, 0, wipedRun.stderr);

		const noWait = `${dir}/freeze-eval-nowait.png`;
		const noWaitRun = await runAgentshot([page, noWait, '--freeze', '--eval', EVAL_TEXT, ...CAPTURE_ARGS]);
		assert.equal(noWaitRun.code, 0, noWaitRun.stderr);

		const referenceBytes = await readBytes(reference);
		const wipedBytes = await readBytes(wiped);
		const noWaitBytes = await readBytes(noWait);

		// Sanity: the two references must differ, or the identity assertion below
		// proves nothing.
		assert.notEqual(
			sha256(referenceBytes),
			sha256(wipedBytes),
			'the frozen loop render and the eval render came out identical; the fixture is not reproducing the wipe and the test would prove nothing'
		);

		assert.equal(
			sha256(noWaitBytes),
			sha256(referenceBytes),
			'--freeze --eval with no --wait did not match the long-wait reference: the rAF loop wiped the eval mutation before the shot'
		);
		assert.notEqual(
			sha256(noWaitBytes),
			sha256(wipedBytes),
			'the no-wait --eval capture matched the unmutated render; the eval never took effect'
		);
	});

	it('keeps the existing --json keys when --freeze is used', async () => {
		const output = `${dir}/freeze-json.png`;

		const result = await runAgentshot([
			FREEZE_PAGE,
			output,
			'--freeze',
			'--wait',
			'500',
			...CAPTURE_ARGS,
			'--json'
		]);

		assertFlagExists(result);
		assert.equal(result.code, 0, result.stderr);

		const json = JSON.parse(result.stdout);
		assert.ok(json, `--json produced no parseable output: ${result.stdout}`);

		for (const key of BASELINE_JSON_KEYS) {
			assert.ok(key in json, `--json lost the existing key ${key}; got ${Object.keys(json)}`);
		}

		assert.equal(json.width, 600);
		assert.equal(json.height, 400);
	});
});