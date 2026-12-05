// Feature: explicit output format (`--format png|jpeg`, `--quality N`) —
// handoff issue 7.
//
// Today the format is inferred from the file extension alone, which means an
// agent that asks for a JPEG and names the file .png gets JPEG bytes in a PNG
// file and no way to notice.

import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';

import {
	runAgentshot,
	fixtureUrl,
	makeScratchDir,
	cleanup,
	readBytes,
	pngDimensions,
	jpegDimensions,
	parseJson
} from './harness.mjs';

const LAYOUT = fixtureUrl('layout.html');

function startsWithJpeg(buffer) {
	return buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

describe('agentshot --format / --quality', () => {
	let dir;

	before(async () => {
		dir = await makeScratchDir();
	});

	after(async () => {
		await cleanup(dir);
	});

	it('writes real JPEG bytes when --format jpeg overrides a .png filename', async () => {
		const output = `${dir}/override.png`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--selector',
			'#status',
			'--device-scale-factor',
			'1',
			'--format',
			'jpeg',
			'--json'
		]);

		assert.equal(result.code, 0, result.stderr);
		assert.doesNotMatch(result.stderr, /Unknown option/, 'feature is not implemented');

		const buffer = await readBytes(output);
		assert.ok(startsWithJpeg(buffer), 'file does not start with the JPEG magic bytes');
		assert.ok(jpegDimensions(buffer), 'file is not a parseable JPEG');

		const json = parseJson(result.stdout);
		assert.equal(json.format, 'jpeg', '--json should report the format that was used');
	});

	it('writes real PNG bytes when --format png overrides a .jpg filename', async () => {
		const output = `${dir}/override.jpg`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--selector',
			'#status',
			'--device-scale-factor',
			'1',
			'--format',
			'png',
			'--json'
		]);

		assert.equal(result.code, 0, result.stderr);
		assert.doesNotMatch(result.stderr, /Unknown option/, 'feature is not implemented');

		const buffer = await readBytes(output);
		assert.ok(pngDimensions(buffer), 'file is not a parseable PNG');

		assert.equal(parseJson(result.stdout).format, 'png');
	});

	it('still infers the format from the extension when --format is absent', async () => {
		// Back-compat: existing behaviour must not change.
		const output = `${dir}/inferred.jpg`;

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

		const buffer = await readBytes(output);
		assert.ok(startsWithJpeg(buffer), 'extension inference regressed: .jpg is no longer JPEG');
		assert.equal(parseJson(result.stdout).format, 'jpeg');
	});

	it('honours --quality for JPEG and produces a visibly smaller file at low quality', async () => {
		// Quality has to actually reach the encoder; a flag that is parsed and
		// then dropped would pass a weaker test.
		const low = `${dir}/q10.jpg`;
		const high = `${dir}/q95.jpg`;

		const base = [
			'--selector',
			'#busy',
			'--device-scale-factor',
			'1',
			'--format',
			'jpeg'
		];

		const lowRun = await runAgentshot([LAYOUT, low, ...base, '--quality', '10']);
		const highRun = await runAgentshot([LAYOUT, high, ...base, '--quality', '95']);

		assert.equal(lowRun.code, 0, lowRun.stderr);
		assert.equal(highRun.code, 0, highRun.stderr);
		assert.doesNotMatch(lowRun.stderr, /Unknown option/, 'feature is not implemented');

		const lowBytes = (await readBytes(low)).length;
		const highBytes = (await readBytes(high)).length;

		assert.ok(
			lowBytes < highBytes,
			`--quality had no effect: q10=${lowBytes} bytes, q95=${highBytes} bytes`
		);
	});

	it('rejects --quality with PNG instead of crashing inside Playwright', async () => {
		// Playwright throws "options.quality is unsupported for the png
		// screenshots". That raw error tells an agent nothing about which flag
		// to change, so agentshot must reject the combination itself.
		const output = `${dir}/quality-png.png`;

		const result = await runAgentshot([
			LAYOUT,
			output,
			'--selector',
			'#status',
			'--format',
			'png',
			'--quality',
			'80'
		]);

		assert.notEqual(result.code, 0, 'expected --quality with --format png to fail');
		assert.match(
			result.stderr,
			/--quality.*--format jpeg|--format jpeg.*--quality/i,
			`stderr should say quality needs JPEG, got: ${result.stderr}`
		);
	});

	it('rejects a --format value that is not png or jpeg', async () => {
		const output = `${dir}/bad-format.png`;

		const result = await runAgentshot([LAYOUT, output, '--format', 'webp']);

		assert.notEqual(result.code, 0);
		assert.match(result.stderr, /--format must be/, result.stderr);
	});

	it('names a --temp file with the format that was actually used', async () => {
		// Without this, `--format jpeg --temp` writes JPEG bytes into a file
		// named .png, and the agent has no way to tell.
		const result = await runAgentshot([
			LAYOUT,
			'--temp',
			'--format',
			'jpeg',
			'--device-scale-factor',
			'1',
			'--json'
		]);

		assert.equal(result.code, 0, result.stderr);
		assert.doesNotMatch(result.stderr, /Unknown option/, 'feature is not implemented');

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);
		assert.match(json.output, /\.jpe?g$/i, `temp file should be named .jpg for JPEG: ${json.output}`);
		assert.ok(startsWithJpeg(await readBytes(json.output)));
	});
});