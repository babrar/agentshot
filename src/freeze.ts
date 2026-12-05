// The --freeze shim, injected via page.addInitScript before any page script
// runs.
//
// Two parts are both load-bearing, and CDP virtual time was evaluated and
// rejected as an alternative (its budget/pause policies either hang file://
// navigation or leave a real-time window; runs were still not pixel-identical):
//
// 1. A hard frame cap. Without it, how many requestAnimationFrame frames run
//    before the screenshot depends on real time, so two runs draw different
//    pixels (spike-verified: uncapped shim -> different PNGs, capped ->
//    identical). The cap is deliberately small so it is reached well within a
//    typical --wait; a time limit is only a backstop for pages on machines so
//    slow that even the cap takes seconds.
// 2. A seeded Math.random, because animated pages commonly derive their
//    initial state from it.
//
// Best-effort by design: a page whose nondeterminism does not flow through
// Math.random/requestAnimationFrame (Date.now(), canvas noise, web fonts,
// video) still varies. --help says so too.
//
// Note: stopping rAF breaks Playwright's default polling:'raf' in
// waitForFunction, which is why capture.ts polls --wait-for-function on an
// interval instead.
const FREEZE_FRAME_LIMIT = 10;
const FREEZE_TIME_LIMIT_MS = 3000;

export const FREEZE_INIT_SCRIPT = `(() => {
	let seed = 0x9e3779b9;
	Math.random = () => {
		seed = (seed * 1664525 + 1013904223) >>> 0;
		return seed / 4294967296;
	};

	const startedAt = performance.now();
	let frames = 0;
	const nativeRequestAnimationFrame =
		window.requestAnimationFrame && window.requestAnimationFrame.bind(window);

	if (!nativeRequestAnimationFrame) {
		return;
	}

	window.requestAnimationFrame = (callback) => {
		if (frames >= ${FREEZE_FRAME_LIMIT} || performance.now() - startedAt > ${FREEZE_TIME_LIMIT_MS}) {
			return 0;
		}
		frames += 1;
		return nativeRequestAnimationFrame(callback);
	};
})();`;