// Feature: console/page-error reporting (`--check-errors`, richer `--json`)
// — handoff issue 3.
//
// Requirement under test (HANDOFF-agentshot.md, issue 3, verbatim acceptance):
//   "A fixture page that calls console.error and throws on load: default run
//   exits 0 with a stderr summary; --check-errors exits 2; --json lists both."
// Plus the stated behavior details:
//   - always collect console errors/warnings, uncaught pageerrors, failed
//     requests;
//   - default: compact stderr summary when non-empty, capture still succeeds,
//     exit 0;
//   - --check-errors: any error is fatal -> exit 2, screenshot STILL written;
//   - --json gains additive `errors: [{type, text, location}]` and `warnings`;
//     existing keys (output, url, temporary, width, height, fileSizeBytes,
//     durationMs, mode) must not change.
//
// Fixture: test/fixtures/errors.html emits a console.error, a console.warn,
// an uncaught throw at +50ms (pageerror), and loads a missing image
// (requestfailed + a browser-generated console echo of it).
// Every run passes --wait 300 so the +50ms throw has certainly fired before
// capture, and --device-scale-factor 1 so the 1280x900 capture stays
// attributable. The clean-page back-compat test captures a #status region
// (260x40) instead, to stay under the 1024 downscale-advisory threshold.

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

const ERRORS = fixtureUrl('errors.html');
const LAYOUT = fixtureUrl('layout.html');

describe('agentshot error reporting', () => {
	let dir;

	before(async () => {
		dir = await makeScratchDir();
	});

	after(async () => {
		await cleanup(dir);
	});

	it('exits 0 by default and prints a stderr summary naming the page errors', async () => {
		// Issue 3: "Default: print a compact summary to stderr when non-empty
		// (capture still succeeds, exit 0)."
		const output = `${dir}/errors-default.png`;

		const result = await runAgentshot([
			ERRORS,
			output,
			'--wait',
			'300',
			'--device-scale-factor',
			'1'
		]);

		// Guard against a vacuous pass if this test ever grows a new flag.
		assert.doesNotMatch(result.stderr, /Unknown option/, 'feature is not implemented');

		assert.equal(result.code, 0, `default run must still succeed, got ${result.code}\n${result.stderr}`);
		assert.ok(existsSync(output), 'the screenshot must still be written on the default run');
		assert.ok(pngDimensions(await readBytes(output)), 'written file is not a PNG');

		// The summary must name what actually went wrong, not just say "errors".
		assert.match(
			result.stderr,
			/FIXTURE_CONSOLE_ERROR/,
			`stderr summary must surface the console.error text, got: ${result.stderr}`
		);
		assert.match(
			result.stderr,
			/FIXTURE_PAGE_ERROR/,
			`stderr summary must surface the uncaught pageerror, got: ${result.stderr}`
		);
	});

	it('--check-errors exits 2 and still writes the screenshot', async () => {
		// Issue 3: "--check-errors: treat any collected error as fatal -> exit
		// code 2, screenshot still written for inspection."
		const output = `${dir}/errors-check.png`;

		const result = await runAgentshot([
			ERRORS,
			output,
			'--wait',
			'300',
			'--device-scale-factor',
			'1',
			'--check-errors'
		]);

		// Without this guard the test could pass vacuously: "Unknown option:
		// --check-errors" also exits non-zero.
		assert.doesNotMatch(result.stderr, /Unknown option/, 'feature is not implemented');

		assert.equal(
			result.code,
			2,
			`--check-errors must exit 2 for collected errors, got ${result.code}\n${result.stderr}`
		);
		assert.ok(existsSync(output), `screenshot must still be written under --check-errors: ${output}`);
		assert.ok(pngDimensions(await readBytes(output)), 'written file is not a PNG');
	});

	it('--json classifies console errors, pageerrors, and warnings into errors/warnings', async () => {
		// Issue 3: "--json gains errors: [{ type, text, location }] and
		// warnings: [...]. Keep this additive." The console.warn must land in
		// warnings, NOT errors; the setTimeout throw must land in errors as a
		// pageerror.
		const output = `${dir}/errors-json.png`;

		const result = await runAgentshot([
			ERRORS,
			output,
			'--wait',
			'300',
			'--device-scale-factor',
			'1',
			'--json'
		]);

		assert.equal(result.code, 0, `default run must succeed, got ${result.code}\n${result.stderr}`);

		const json = parseJson(result.stdout);
		assert.ok(json, `--json produced no parseable output: ${result.stdout}`);

		assert.ok(Array.isArray(json.errors), `--json.errors must be an array, got: ${JSON.stringify(json.errors)}`);
		assert.ok(Array.isArray(json.warnings), `--json.warnings must be an array, got: ${JSON.stringify(json.warnings)}`);

		for (const entry of json.errors) {
			assert.equal(typeof entry.text, 'string', `error entry needs text: ${JSON.stringify(entry)}`);
			assert.equal(typeof entry.type, 'string', `error entry needs type: ${JSON.stringify(entry)}`);
			assert.ok('location' in entry, `error entry needs location: ${JSON.stringify(entry)}`);
		}

		const consoleError = json.errors.find((entry) => /FIXTURE_CONSOLE_ERROR/.test(entry.text));
		assert.ok(consoleError, `--json.errors must include the console.error; got ${JSON.stringify(json.errors)}`);

		const pageError = json.errors.find((entry) => /FIXTURE_PAGE_ERROR/.test(entry.text));
		assert.ok(
			pageError,
			`the uncaught throw must appear as an error (pageerror); got ${JSON.stringify(json.errors)}`
		);
		assert.match(
			pageError.type,
			/pageerror/i,
			`the thrown error should be classified as a pageerror, got type "${pageError.type}"`
		);

		// console.warn -> warnings, never errors.
		assert.ok(
			json.warnings.some((entry) => /FIXTURE_CONSOLE_WARNING/.test(entry.text)),
			`console.warn must appear in --json.warnings; got ${JSON.stringify(json.warnings)}`
		);
		assert.equal(
			json.errors.some((entry) => /FIXTURE_CONSOLE_WARNING/.test(entry.text)),
			false,
			'console.warn must NOT be classified as an error'
		);
	});

	it('reports a failed request exactly once, not twice (no double-reporting)', async () => {
		// Spike-verified fact: every failed request ALSO emits a browser-generated
		// console error ("Failed to load resource: ..."). If both were reported,
		// one missing asset would double-report and --check-errors would fire
		// spuriously on pages with a single failed request. This pins that the
		// missing image is attributed to exactly one error entry.
		const output = `${dir}/errors-dedup.png`;

		const result = await runAgentshot([
			ERRORS,
			output,
			'--wait',
			'300',
			'--device-scale-factor',
			'1',
			'--json'
		]);

		assert.equal(result.code, 0, result.stderr);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);
		assert.ok(Array.isArray(json.errors), `--json.errors must be an array: ${result.stdout}`);

		const missingImageEntries = json.errors.filter((entry) =>
			/definitely-missing|Failed to load resource/i.test(`${entry.text} ${JSON.stringify(entry.location ?? '')}`)
		);

		assert.equal(
			missingImageEntries.length,
			1,
			`the single failed request must be reported exactly once (requestfailed AND its browser console echo deduplicated); got ${missingImageEntries.length}: ${JSON.stringify(missingImageEntries)}`
		);
	});

	it('a clean page produces no stderr noise and leaves existing --json keys intact', async () => {
		// Back-compat requirement: "existing keys (output, url, temporary,
		// width, height, fileSizeBytes, durationMs, mode) must not change", and
		// the stderr summary only appears "when non-empty". layout.html emits no
		// console errors. The intent is "a clean PAGE produces no ERROR noise",
		// so the capture must stay under the 1024px downscale threshold by
		// geometry rather than by --quiet-notes (which would stop testing the
		// note path at all): --selector "#status" at DSF 1 is 260x40. --json
		// must still gain errors/warnings (empty here), since the handoff says
		// collection is always on.
		const output = `${dir}/clean.png`;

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
		assert.equal(result.stderr.trim(), '', `clean page must print nothing to stderr, got: ${result.stderr}`);

		const json = parseJson(result.stdout);
		assert.ok(json, result.stdout);

		// Existing keys, unchanged.
		assert.equal(json.output, output);
		assert.equal(json.url, LAYOUT);
		assert.equal(json.temporary, false);
		assert.equal(typeof json.fileSizeBytes, 'number');
		assert.ok(json.fileSizeBytes > 0);
		assert.equal(typeof json.durationMs, 'number');
		assert.ok(['full-page', 'clip', 'selector'].includes(json.mode), `unexpected mode: ${json.mode}`);

		const dimensions = pngDimensions(await readBytes(output));
		assert.ok(dimensions, 'no PNG written');
		assert.equal(json.width, dimensions.width);
		assert.equal(json.height, dimensions.height);

		// Collection is always on, so a clean page reports empty arrays rather
		// than omitting the keys.
		assert.deepEqual(json.errors, [], 'clean page should report no errors');
		assert.deepEqual(json.warnings, [], 'clean page should report no warnings');
	});
});