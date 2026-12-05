import { mkdir, stat } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { type Browser, type Locator, type Page } from 'playwright';
import type { CaptureOptions, CaptureResult, CapturedIssue, ClipRect } from './types.js';
import { launchAgentshotBrowser } from './browser.js';
import { FREEZE_INIT_SCRIPT } from './freeze.js';

type Clip = ClipRect;

// Chromium reports a failed request twice: once as `requestfailed` and again
// as a generated console error. Matching that generated text keeps --check-errors
// from firing on a single missing asset.
const GENERATED_RESOURCE_ERROR = /^Failed to load resource/i;

type ImageFormat = 'jpeg' | 'png';

function sleep(ms: number) {
	return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}
function clampClip(clip: Clip, pageWidth: number, pageHeight: number): Clip {
	const x = Math.max(0, Math.floor(clip.x));
	const y = Math.max(0, Math.floor(clip.y));
	const width = Math.max(1, Math.min(Math.floor(clip.width), Math.floor(pageWidth - x)));
	const height = Math.max(1, Math.min(Math.floor(clip.height), Math.floor(pageHeight - y)));

	return { x, y, width, height };
}

function intersectRect(a: Clip, b: Clip): Clip {
	const x = Math.max(a.x, b.x);
	const y = Math.max(a.y, b.y);
	const right = Math.min(a.x + a.width, b.x + b.width);
	const bottom = Math.min(a.y + a.height, b.y + b.height);

	return { x, y, width: right - x, height: bottom - y };
}

// clampClip alone can never produce an empty clip: it floors every edge with
// Math.max(1, ...), so a fully off-page rectangle silently becomes a 1x1 PNG.
// The emptiness test has to happen before clamping, which is why this exists.
function resolveClip(clip: Clip, pageWidth: number, pageHeight: number): Clip {
	if (clip.width <= 0 || clip.height <= 0 || clip.x >= pageWidth || clip.y >= pageHeight) {
		throw new Error(
			`Clip is empty: it does not overlap the ${pageWidth}x${pageHeight} page ` +
				`(x=${Math.round(clip.x)} y=${Math.round(clip.y)} width=${Math.round(clip.width)} ` +
				`height=${Math.round(clip.height)}). Nothing was captured.`
		);
	}

	return clampClip(clip, pageWidth, pageHeight);
}

function getFormat(output: string, explicit: ImageFormat | null = null): ImageFormat {
	if (explicit) {
		return explicit;
	}

	const extension = extname(output).toLowerCase();
	return extension === '.jpg' || extension === '.jpeg' ? 'jpeg' : 'png';
}

function getPngDimensions(image: Buffer) {
	if (image.length < 24 || image.toString('ascii', 1, 4) !== 'PNG') {
		return null;
	}

	return {
		width: image.readUInt32BE(16),
		height: image.readUInt32BE(20)
	};
}

function getJpegDimensions(image: Buffer) {
	let offset = 2;

	while (offset < image.length - 9) {
		if (image[offset] !== 0xff) {
			offset += 1;
			continue;
		}

		const marker = image[offset + 1];
		offset += 2;

		if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
			continue;
		}

		const segmentLength = image.readUInt16BE(offset);
		const isStartOfFrame =
			(marker >= 0xc0 && marker <= 0xc3) ||
			(marker >= 0xc5 && marker <= 0xc7) ||
			(marker >= 0xc9 && marker <= 0xcb) ||
			(marker >= 0xcd && marker <= 0xcf);

		if (isStartOfFrame) {
			return {
				height: image.readUInt16BE(offset + 3),
				width: image.readUInt16BE(offset + 5)
			};
		}

		offset += segmentLength;
	}

	return null;
}

function getImageDimensions(image: Buffer, format: ImageFormat) {
	return format === 'png' ? getPngDimensions(image) : getJpegDimensions(image);
}

async function getPageSize(page: Page) {
	return page.evaluate(() => {
		const root = document.scrollingElement || document.documentElement;
		const body = document.body;

		return {
			width: Math.max(root.scrollWidth, body?.scrollWidth ?? 0, window.innerWidth),
			height: Math.max(root.scrollHeight, body?.scrollHeight ?? 0, window.innerHeight)
		};
	});
}

async function triggerLazyLoadedContent(page: Page) {
	await page.evaluate(async () => {
		const sleepInPage = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
		document
			.querySelectorAll<HTMLImageElement>('img[loading="lazy"]')
			.forEach((image) => (image.loading = 'eager'));

		const root = document.scrollingElement || document.documentElement;
		const viewport = window.innerHeight || 800;
		const step = Math.max(240, Math.floor(viewport * 0.75));
		const height = () => Math.max(root.scrollHeight, document.body?.scrollHeight ?? 0);

		for (let y = 0; y < height(); y += step) {
			window.scrollTo(0, y);
			window.dispatchEvent(new Event('scroll'));
			await sleepInPage(180);
		}

		window.scrollTo(0, height());
		window.dispatchEvent(new Event('scroll'));
		await sleepInPage(350);
		window.scrollTo(0, 0);
		await sleepInPage(250);
	});
}

async function findVisibleLocatorInFrames(page: Page, selector: string, timeoutMs: number): Promise<Locator> {
	const deadline = Date.now() + timeoutMs;
	let lastError: unknown = null;

	while (Date.now() <= deadline) {
		for (const frame of page.frames()) {
			const locator = frame.locator(selector).first();

			try {
				if (await locator.isVisible({ timeout: 100 })) {
					return locator;
				}
			} catch (error) {
				lastError = error;
			}
		}

		await sleep(100);
	}

	if (lastError instanceof Error) {
		throw lastError;
	}

	throw new Error(`Timed out waiting for visible selector before click: ${selector}`);
}

async function runPreCaptureActions(page: Page, actions: CaptureOptions['actions'], timeoutMs: number) {
	for (const action of actions) {
		const timeout = action.optional ? Math.min(timeoutMs, 2500) : timeoutMs;

		try {
			const locator = await findVisibleLocatorInFrames(page, action.selector, timeout);

			if (action.type === 'click') {
				await locator.click({ timeout });
			} else {
				await locator.hover({ timeout });
			}

			await sleep(250);
		} catch (error) {
			if (!action.optional) {
				throw error;
			}
		}
	}
}

async function computeSelectorClip(
	page: Page,
	selector: string,
	index: number,
	padding: number,
	timeoutMs: number
) {
	const locator = page.locator(selector).nth(index);
	// 'attached', not 'visible': a hidden or transparent element still has a box
	// to capture, and the blank check is what should report the problem. Waiting
	// for visibility here turns that into an opaque timeout.
	await locator.waitFor({ state: 'attached', timeout: timeoutMs });
	await locator.scrollIntoViewIfNeeded();
	await sleep(100);

	// `element` is the element's own box; `padded` is that box grown by padding.
	// --clip is measured from `element`, so padding does not shift the origin.
	const boxes = await locator.evaluate((element, pad) => {
		const rect = element.getBoundingClientRect();
		const left = rect.left + window.scrollX;
		const top = rect.top + window.scrollY;

		return {
			element: { x: left, y: top, width: rect.width, height: rect.height },
			padded: {
				x: left - pad,
				y: top - pad,
				width: rect.width + pad * 2,
				height: rect.height + pad * 2
			}
		};
	}, padding);

	return boxes;
}

function computeVerticalClip(options: CaptureOptions, pageWidth: number, pageHeight: number) {
	const y = options.fromY ?? 0;
	let height: number | null = null;

	if (options.toY !== null) {
		height = options.toY - y;
	} else if (options.clipHeight !== null) {
		height = options.clipHeight;
	}

	if (height === null) {
		return null;
	}

	if (height <= 0) {
		throw new Error('Clip height must be greater than 0.');
	}

	return clampClip({ x: 0, y, width: pageWidth, height }, pageWidth, pageHeight);
}

function locationOf(message: { location(): { url: string } | null }): string | null {
	try {
		return message.location()?.url ?? null;
	} catch {
		return null;
	}
}

// Collectors must be attached before page.goto: Playwright does not deliver
// console or error events retroactively, so attaching afterwards silently
// misses everything the page logged during load.
function attachIssueCollectors(page: Page) {
	const errors: CapturedIssue[] = [];
	const warnings: CapturedIssue[] = [];

	page.on('console', (message) => {
		const text = message.text();

		if (GENERATED_RESOURCE_ERROR.test(text)) {
			return;
		}

		const location = locationOf(message);
		const type = message.type();

		if (type === 'error') {
			errors.push({ type: 'console', text, location });
		} else if (type === 'warning') {
			warnings.push({ type: 'console', text, location });
		}
	});

	page.on('pageerror', (error) => {
		errors.push({ type: 'pageerror', text: error.message, location: null });
	});

	page.on('requestfailed', (request) => {
		errors.push({
			type: 'request',
			text: `Failed to load ${request.url()} (${request.failure()?.errorText ?? 'unknown error'})`,
			location: request.url()
		});
	});

	return { errors, warnings };
}

// Inspects the bytes that were actually written, not what the page claims to
// have painted. Playwright has no pixel API and ships no PNG decoder, so the
// image is handed to Chromium as a data: URL -- no network involved.
async function inspectWrittenPixels(browser: Browser, buffer: Buffer, mime: string) {
	const page = await browser.newPage();

	try {
		await page.setContent('<!doctype html><title>agentshot inspect</title>');

		return await page.evaluate(async (source) => {
			const image = new Image();
			image.src = source;
			await image.decode();

			const canvas = document.createElement('canvas');
			canvas.width = image.naturalWidth;
			canvas.height = image.naturalHeight;

			const context = canvas.getContext('2d', { willReadFrequently: true });

			if (!context) {
				return { distinctColors: 1, maxAlpha: 0 };
			}

			context.drawImage(image, 0, 0);

			const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
			const pixelCount = canvas.width * canvas.height;
			const stride = Math.max(1, Math.floor(pixelCount / 200_000));
			const colors = new Set<number>();
			let maxAlpha = 255;

			for (let pixel = 0; pixel < pixelCount; pixel += stride) {
				const offset = pixel * 4;
				colors.add(
					(((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0)
				);
				maxAlpha = Math.min(maxAlpha, data[offset + 3]);
			}

			return { distinctColors: colors.size, maxAlpha };
		}, `data:${mime};base64,${buffer.toString('base64')}`);
	} finally {
		await page.close();
	}
}

async function launchBrowser(options: CaptureOptions): Promise<Browser> {
	const result = await launchAgentshotBrowser({
		browser: options.browser,
		headed: options.headed
	});
	return result.browser;
}

export async function capture(options: CaptureOptions): Promise<CaptureResult> {
	const startedAt = Date.now();
	const output = resolve(options.output);
	await mkdir(dirname(output), { recursive: true });

	const browser = await launchBrowser(options);

	try {
		const page = await browser.newPage({
			viewport: {
				width: options.width,
				height: options.viewportHeight
			},
			deviceScaleFactor: options.deviceScaleFactor
		});

		page.setDefaultTimeout(options.timeoutMs);

		const { errors, warnings } = attachIssueCollectors(page);

		// --freeze and --init-script only affect scripts that run after page load
		// starts, so they must be registered before goto. The freeze shim goes
		// first so a user --init-script can still override what it seeded.
		if (options.freeze) {
			await page.addInitScript({ content: FREEZE_INIT_SCRIPT });
		}

		for (const initScript of options.initScripts) {
			await page.addInitScript({ path: initScript });
		}

		await page.goto(options.url, {
			waitUntil: options.waitForLoadState,
			timeout: options.timeoutMs
		});

		if (options.waitForSelector) {
			await page.locator(options.waitForSelector).first().waitFor({
				state: 'visible',
				timeout: options.timeoutMs
			});
		}

		if (options.waitForFunction) {
			try {
				// polling: 100, not Playwright's default 'raf': under --freeze the
				// shim stops requestAnimationFrame after the frame cap, and
				// raf-based polling would never run again.
				await page.waitForFunction(options.waitForFunction, undefined, {
					polling: 100,
					timeout: options.timeoutMs
				});
			} catch (error) {
				// Playwright's timeout errors are not exported as a class, so the
				// `name` property is the documented way to recognize them.
				if (error instanceof Error && error.name === 'TimeoutError') {
					throw new Error(
						`--wait-for-function timed out after ${options.timeoutMs}ms waiting for: ${options.waitForFunction}`
					);
				}

				throw error;
			}
		}

		await runPreCaptureActions(page, options.actions, options.timeoutMs);

		if (options.scroll) {
			await triggerLazyLoadedContent(page);
		}

		if (options.waitMs > 0) {
			await sleep(options.waitMs);
		}

		// --freeze means "stop repainting from here on", not "stop after N frames":
		// a still-alive requestAnimationFrame loop would otherwise repaint over
		// the --eval mutations below before the shot (reproduced: the loop's text
		// won over the eval's with the default --wait 0). The flag is set and the
		// already-pending frame cancelled (the flag alone lets that one in-flight
		// callback repaint after the eval) at the same seam the evals run at --
		// after every navigation, wait, action, and scroll step -- guarded so a
		// user --init-script that replaced the shim's state object cannot break
		// the run.
		if (options.freeze) {
			await page.evaluate(() => {
				const state = (
					window as unknown as {
						__agentshotFreeze?: { halted: boolean; cancelPending?: () => void };
					}
				).__agentshotFreeze;

				if (state) {
					state.halted = true;

					if (typeof state.cancelPending === 'function') {
						state.cancelPending();
					}
				}
			});
		}

		// --eval runs after every navigation, wait, action, and scroll step and
		// immediately before capture, so it sees the settled page. A failure
		// aborts the run: a half-mutated page must never be reported as a
		// successful capture. page.evaluate(string) uses eval semantics, so
		// statements and newlines work; return values are not promised
		// (non-serializable results silently become undefined).
		for (const evaluation of options.evalScripts) {
			try {
				await page.evaluate(evaluation.source);
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error);
				throw new Error(`${evaluation.flag} failed: ${detail}`);
			}
		}

		const pageSize = await getPageSize(page);
		const format = getFormat(output, options.format);
		let screenshotBuffer: Buffer | null = null;
		let mode: CaptureResult['mode'] = 'full-page';
		let effectiveClip: Clip | null = null;
		let screenshotWidth = options.fullPage ? pageSize.width : options.width;
		let screenshotHeight = options.fullPage ? pageSize.height : options.viewportHeight;

		// Playwright rejects `quality` outright for PNG screenshots, so it is only
		// attached when the encoder is actually JPEG.
		const shotOptions = {
			path: output,
			type: format,
			// --freeze also stops CSS animations and transitions at capture time,
			// so pixels cannot depend on where in an animation the shot lands.
			...(options.freeze ? { animations: 'disabled' as const } : {}),
			...(format === 'jpeg' && options.quality !== null ? { quality: options.quality } : {})
		};

		if (options.selector) {
			const { element, padded } = await computeSelectorClip(
				page,
				options.selector,
				options.selectorIndex,
				options.padding,
				options.timeoutMs
			);

			// With --selector, --clip is measured from the element's own top-left
			// corner, so `--clip 0,0,W,H` means "the top-left WxH of this element"
			// regardless of --padding. --from/--to do not apply in selector mode.
			const clip = options.clip
				? resolveClip(
						{
							x: element.x + options.clip.x,
							y: element.y + options.clip.y,
							width: options.clip.width,
							height: options.clip.height
						},
						pageSize.width,
						pageSize.height
					)
				: clampClip(padded, pageSize.width, pageSize.height);

			screenshotBuffer = await page.screenshot({ ...shotOptions, fullPage: true, clip });
			screenshotWidth = clip.width;
			screenshotHeight = clip.height;
			mode = 'selector';
			effectiveClip = clip;
		} else {
			const verticalClip = computeVerticalClip(options, pageSize.width, pageSize.height);
			const verticalBase: Clip = verticalClip ?? {
				x: 0,
				y: 0,
				width: pageSize.width,
				height: pageSize.height
			};

			if (options.clip) {
				// --clip and --from/--to intersect rather than overwrite.
				const clip = resolveClip(
					intersectRect(verticalBase, options.clip),
					pageSize.width,
					pageSize.height
				);

				// The clip is in document coordinates, which only fullPage:true
				// honours, so --no-full-page cannot apply once --clip is given.
				screenshotBuffer = await page.screenshot({ ...shotOptions, fullPage: true, clip });
				screenshotWidth = clip.width;
				screenshotHeight = clip.height;
				mode = 'clip';
				effectiveClip = clip;
			} else if (verticalClip) {
				screenshotBuffer = await page.screenshot({ ...shotOptions, fullPage: true, clip: verticalClip });
				screenshotWidth = verticalClip.width;
				screenshotHeight = verticalClip.height;
				mode = 'clip';
				effectiveClip = verticalClip;
			} else {
				screenshotBuffer = await page.screenshot({ ...shotOptions, fullPage: options.fullPage });
			}
		}

		const imageDimensions = screenshotBuffer ? getImageDimensions(screenshotBuffer, format) : null;

		if (imageDimensions) {
			screenshotWidth = imageDimensions.width;
			screenshotHeight = imageDimensions.height;
		}

		const durationMs = Date.now() - startedAt;
		const fileSizeBytes = (await stat(output)).size;
		const longEdge = Math.max(screenshotWidth, screenshotHeight);
		const pixels = screenshotBuffer
			? await inspectWrittenPixels(browser, screenshotBuffer, format === 'jpeg' ? 'image/jpeg' : 'image/png')
			: { distinctColors: 1, maxAlpha: 255 };

		return {
			output,
			url: options.url,
			temporary: options.temporary,
			width: screenshotWidth,
			height: screenshotHeight,
			fileSizeBytes,
			durationMs,
			mode,
			clip: effectiveClip,
			format,
			errors,
			warnings,
			blank: pixels.distinctColors <= 1 || pixels.maxAlpha === 0,
			// Advisory only: the threshold (--note-above-dim) moves the warning line, it
			// never resizes the written image. Measured prototype resizes made
			// files bigger (40KB -> 53KB pure-JS, -> 112KB canvas PNG), so the
			// tool warns instead.
			downscaleAdvisory: longEdge > options.noteAboveDim
		};
	} finally {
		await browser.close();
	}
}
