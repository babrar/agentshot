// A rectangle in page (CSS) pixels, measured from the top-left of the document.
// Device pixels are the rendered output size: clip x deviceScaleFactor.
export type ClipRect = {
	x: number;
	y: number;
	width: number;
	height: number;
};

// One console message, uncaught exception, or failed request.
export type CapturedIssue = {
	type: string;
	text: string;
	location: string | null;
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
	// Treat any collected page error as fatal (exit 2).
	checkErrors: boolean;
	// Suppress advisory notes on stderr (the downscale note and page warnings).
	quietNotes: boolean;
	// Long edge in device pixels above which the downscale advisory fires
	// (--note-above-dim). Advisory only: agentshot never resizes the image.
	// Default 1024 — below it 13px-class text is still legible to the model;
	// the old 1568 default never fired in the --device-scale-factor 1
	// configuration.
	noteAboveDim: number;
	// Do not warn about a uniform-colour capture.
	allowBlank: boolean;
	fullPage: boolean;
	waitForSelector: string | null;
	// Pre-capture JS to evaluate in the page, in the order given (--eval and
	// --eval-file). `flag` names the originating flag so a failure can be
	// reported against the exact flag that supplied the script.
	evalScripts: Array<{ flag: '--eval' | '--eval-file'; source: string }>;
	// Script files injected before page scripts run (--init-script), in order.
	initScripts: string[];
	// JS expression polled until truthy (--wait-for-function).
	waitForFunction: string | null;
	// Best-effort deterministic capture (--freeze): installs the freeze shim
	// before page scripts and disables CSS animations at capture time.
	freeze: boolean;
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
	errors: CapturedIssue[];
	warnings: CapturedIssue[];
	// True when the written image is a single uniform colour or fully transparent.
	blank: boolean;
	// True when the long edge is over the threshold at which image APIs start
	// downscaling, so the model may not see it at full size.
	downscaleAdvisory: boolean;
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
