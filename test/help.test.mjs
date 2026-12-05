// Feature: `--help` must describe the real CLI surface — handoff issue 8.
//
// The handoff's complaint was that an agent reading --help cannot discover
// flags the binary actually accepts, which costs a round trip. This test makes
// that impossible to regress: it reads the flags out of the parser and checks
// each one is documented.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { runAgentshot, REPO_ROOT } from './harness.mjs';

describe('agentshot --help coverage', () => {
	it('documents every flag the parser accepts', async () => {
		const help = await runAgentshot(['--help']);
		assert.equal(help.code, 0, help.stderr);

		// Flags that are positional or purely informational need no --help entry.
		const source = await readFile(join(REPO_ROOT, 'src', 'index.ts'), 'utf8');
		const parsed = new Set();

		for (const match of source.matchAll(/case\s+'(--[a-z0-9-]+)'/g)) {
			parsed.add(match[1]);
		}

		assert.ok(parsed.size >= 25, `expected to find the flag list in src/index.ts, found ${parsed.size}`);

		const undocumented = [...parsed].filter((flag) => !help.stdout.includes(flag)).sort();

		assert.deepEqual(
			undocumented,
			[],
			`these flags are accepted by the CLI but missing from --help: ${undocumented.join(', ')}`
		);
	});

	it('documents the legacy flags kept for 0.2 compatibility', async () => {
		// --api-url / --license-key / --no-report are still accepted so saved
		// commands keep working. An agent that meets them must be able to learn
		// they are no-ops rather than guess.
		const help = await runAgentshot(['--help']);

		for (const flag of ['--api-url', '--license-key', '--no-report']) {
			assert.ok(help.stdout.includes(flag), `${flag} is accepted but undocumented`);
		}

		assert.match(
			help.stdout,
			/ignored|no-op|no longer/i,
			'--help should explain that the legacy flags do nothing'
		);
	});

	it('documents the AGENTSHOT_CHROME_PATH environment variable', async () => {
		// browser.ts reads AGENTSHOT_CHROME_PATH as an alias for
		// AGENTSHOT_BROWSER_PATH, but --help only mentions the latter.
		const help = await runAgentshot(['--help']);

		assert.ok(
			help.stdout.includes('AGENTSHOT_CHROME_PATH'),
			'AGENTSHOT_CHROME_PATH is honoured but undocumented'
		);
	});
});