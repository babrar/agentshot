// The --freeze shim, injected via page.addInitScript before any page script
// runs.
//
// Two parts are both load-bearing, and CDP virtual time was evaluated and
// rejected as an alternative (its budget/pause policies either hang file://
// navigation or leave a real-time window; runs were still not pixel-identical):
//
// 1. A halt switch plus a hard frame cap. capture.ts halts the shim right
//    before --eval runs, so the page stops repainting at the point agentshot
//    takes control -- a capping-only shim leaves the loop alive during
//    --eval, and the loop then wipes the eval's mutation before the shot
//    (reproduced: the loop's text appeared in the PNG instead of the eval's
//    with the default --wait 0). The halt must also cancel the frame that is
//    already pending: setting the flag alone lets that one in-flight callback
//    fire after the eval and repaint over it (verified: without the cancel the
//    loop still won). The cap and time limit remain as the backstop for pages
//    that never get the halt (and for any rAF the shim sees outside the
//    capture flow): without any bound, how many frames run before the
//    screenshot depends on real time, so two runs draw different pixels
//    (spike-verified: uncapped shim -> different PNGs, bounded -> identical).
//    The time limit covers pages on machines so slow that even the frame cap
//    takes seconds.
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
	// capture.ts flips halted to true and cancels the pending frame immediately
	// before running --eval, so a page animation loop cannot repaint over the
	// eval's mutation.
	window.__agentshotFreeze = { halted: false };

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

	const nativeCancelAnimationFrame =
		window.cancelAnimationFrame && window.cancelAnimationFrame.bind(window);
	let pendingHandle = 0;

	window.__agentshotFreeze.cancelPending = () => {
		if (pendingHandle && nativeCancelAnimationFrame) {
			nativeCancelAnimationFrame(pendingHandle);
			pendingHandle = 0;
		}
	};

	window.requestAnimationFrame = (callback) => {
		if (
			window.__agentshotFreeze.halted ||
			frames >= ${FREEZE_FRAME_LIMIT} ||
			performance.now() - startedAt > ${FREEZE_TIME_LIMIT_MS}
		) {
			return 0;
		}
		frames += 1;
		pendingHandle = nativeRequestAnimationFrame(callback);
		return pendingHandle;
	};
})();`;