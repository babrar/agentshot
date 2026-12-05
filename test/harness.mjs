// Test harness for agentshot.
//
// Every test here drives the REAL built CLI (`dist/index.js`) as a subprocess,
// exactly as an agent would, and asserts on what the agent actually observes:
// exit code, stdout, stderr, the --json payload, and the bytes on disk.
// Nothing imports src/ directly, so a test cannot pass by testing a helper
// that the CLI does not really use.

import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..');
export const CLI = join(REPO_ROOT, 'dist', 'index.js');
export const FIXTURE_DIR = join(HERE, 'fixtures');

// file:// URL for a fixture page. agentshot rejects bare relative paths, so
// tests must pass an absolute URL like a real caller would.
export function fixtureUrl(name) {
	return pathToFileURL(join(FIXTURE_DIR, name)).href;
}

// Runs the CLI and captures what an agent sees. Never throws on non-zero exit;
// exit codes are part of the contract under test.
export function runAgentshot(args, options = {}) {
	return new Promise((resolveRun, rejectRun) => {
		const child = spawn(process.execPath, [CLI, ...args], {
			cwd: options.cwd ?? REPO_ROOT,
			env: { ...process.env, ...(options.env ?? {}) }
		});

		let stdout = '';
		let stderr = '';

		child.stdout.on('data', (chunk) => {
			stdout += chunk;
		});
		child.stderr.on('data', (chunk) => {
			stderr += chunk;
		});

		child.on('error', rejectRun);
		child.on('close', (code, signal) => {
			resolveRun({ code, signal, stdout, stderr });
		});
	});
}

// Per-test scratch directory, removed by the caller. Screenshots land here so
// tests never write into the repo or collide with each other.
export async function makeScratchDir() {
	return mkdtemp(join(tmpdir(), 'agentshot-test-'));
}

export async function cleanup(dir) {
	await rm(dir, { recursive: true, force: true });
}

export async function readBytes(path) {
	return readFile(path);
}

// Independent PNG/I/JPEG dimension readers. Deliberately re-implemented here
// rather than importing the CLI's own helpers, so the test does not simply
// echo the implementation's assumptions.
export function pngDimensions(buffer) {
	if (buffer.length < 24 || buffer.toString('ascii', 1, 4) !== 'PNG') {
		return null;
	}

	return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

export function jpegDimensions(buffer) {
	let offset = 2;

	while (offset < buffer.length - 9) {
		if (buffer[offset] !== 0xff) {
			offset += 1;
			continue;
		}

		const marker = buffer[offset + 1];
		offset += 2;

		if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
			continue;
		}

		const segmentLength = buffer.readUInt16BE(offset);
		const isFrameHeader =
			(marker >= 0xc0 && marker <= 0xc3) ||
			(marker >= 0xc5 && marker <= 0xc7) ||
			(marker >= 0xc9 && marker <= 0xcb) ||
			(marker >= 0xcd && marker <= 0xcf);

		if (isFrameHeader) {
			return { height: buffer.readUInt16BE(offset + 3), width: buffer.readUInt16BE(offset + 5) };
		}

		offset += segmentLength;
	}

	return null;
}

export function imageDimensions(buffer, format = 'png') {
	return format === 'jpeg' ? jpegDimensions(buffer) : pngDimensions(buffer);
}

export function parseJson(stdout) {
	try {
		return JSON.parse(stdout);
	} catch {
		return null;
	}
}