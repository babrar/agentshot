// A rectangle in page (CSS) pixels, measured from the top-left of the document.
// Device pixels are the rendered output size: clip x deviceScaleFactor.
export type ClipRect = {
	x: number;
	y: number;
	width: number;
	height: number;
};

export type CaptureOptions = {
	url: string;
	output: string;
	temporary: boolean;
	width: number;
	viewportHeight: number;
	deviceScaleFactor: number;
	waitMs: number;
	timeoutMs: number;
	scroll: boolean;
	actions: Array<{
		type: 'click' | 'hover';
		selector: string;
		optional: boolean;
	}>;
	selector: string | null;
	selectorIndex: number;
	padding: number;
	fromY: number | null;
	toY: number | null;
	clipHeight: number | null;
	clip: ClipRect | null;
	// Explicit output format. Null means "infer from the output filename".
	format: 'png' | 'jpeg' | null;
	quality: number | null;
	fullPage: boolean;
	waitForSelector: string | null;
	waitForLoadState: 'load' | 'domcontentloaded' | 'networkidle';
	browser: 'chromium' | 'chrome';
	headed: boolean;
	json: boolean;
};

export type CaptureResult = {
	output: string;
	url: string;
	temporary: boolean;
	width: number;
	height: number;
	fileSizeBytes: number;
	durationMs: number;
	mode: 'full-page' | 'clip' | 'selector';
	// The format that was actually encoded, whether inferred or requested.
	format: 'png' | 'jpeg';
	// The clip that was actually captured, in page pixels, after composition and
	// clamping. Null when the whole page or viewport was captured.
	clip: ClipRect | null;
};

export type DoctorCheck = {
	name: string;
	status: 'ok' | 'warn' | 'fail';
	message: string;
};

export type DoctorResult = {
	status: 'ok' | 'warn' | 'fail';
	checks: DoctorCheck[];
};
