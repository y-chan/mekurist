type CanvasPanOptions = {
	canPan: () => boolean;
	onPan: (dx: number, dy: number) => void;
};

type PanSession = {
	pointerId: number;
	startX: number;
	startY: number;
	lastX: number;
	lastY: number;
	started: boolean;
};

const textEntrySelector = [
	'input',
	'textarea',
	'select',
	'[contenteditable]:not([contenteditable="false"])',
	'[role="textbox"]',
].join(',');

const buttonSelector = 'button, [role="button"]';
const nativeActivationSelector = `${buttonSelector}, a[href]`;

function eventElement(event: Event): Element | null {
	return event.target instanceof Element ? event.target : null;
}

function isTextEntryTarget(target: EventTarget | null): boolean {
	return target instanceof Element && Boolean(target.closest(textEntrySelector));
}

function isButtonTarget(target: EventTarget | null): HTMLElement | null {
	return target instanceof Element ? target.closest<HTMLElement>(buttonSelector) : null;
}

/**
 * Adds Space + primary-pointer-drag panning to a stage. Pan callbacks receive
 * incremental pointer movement in viewport pixels.
 */
export function attachCanvasPan(stage: HTMLElement, { canPan, onPan }: CanvasPanOptions): void {
	let spaceHeld = false;
	let deferredButtonActivation: HTMLElement | null = null;
	let cancelDeferredButtonActivation = false;
	let session: PanSession | null = null;
	let suppressedClickPointerId: number | null = null;

	const updateReadyClass = () => {
		stage.classList.toggle('is-pan-ready', spaceHeld && canPan());
	};

	const clearSession = (releaseCapture: boolean, suppressClick: boolean) => {
		const current = session;
		if (!current) return;
		session = null;
		stage.classList.remove('is-panning');
		if (suppressClick) {
			suppressedClickPointerId = current.pointerId;
		}
		if (releaseCapture && stage.hasPointerCapture(current.pointerId)) {
			try {
				stage.releasePointerCapture(current.pointerId);
			} catch {
				// Pointer capture may already have been released by the browser.
			}
		}
	};

	const onKeyDown = (event: KeyboardEvent) => {
		if (event.code !== 'Space' && event.key !== ' ') return;
		if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
		if (isTextEntryTarget(event.target)) {
			spaceHeld = false;
			deferredButtonActivation = null;
			updateReadyClass();
			return;
		}
		if (session) {
			if (!isButtonTarget(event.target)) event.preventDefault();
			return;
		}
		if (spaceHeld || !canPan()) return;

		spaceHeld = true;
		deferredButtonActivation = isButtonTarget(event.target);
		cancelDeferredButtonActivation = false;
		updateReadyClass();

		// Let native buttons arm their normal Space activation. If a pan starts,
		// the focused button is blurred and its matching keyup is canceled.
		if (!deferredButtonActivation) event.preventDefault();
	};

	const onKeyUp = (event: KeyboardEvent) => {
		if (event.code !== 'Space' && event.key !== ' ') return;
		if (cancelDeferredButtonActivation) event.preventDefault();
		spaceHeld = false;
		deferredButtonActivation = null;
		cancelDeferredButtonActivation = false;
		updateReadyClass();
		if (session?.started) stage.classList.remove('is-panning');
	};

	const onPointerDown = (event: PointerEvent) => {
		// A new press supersedes any stale click marker from a browser that did
		// not emit a click after the preceding pointerup.
		suppressedClickPointerId = null;
		if (!event.isPrimary || event.button !== 0 || !spaceHeld) return;
		if (!canPan()) {
			updateReadyClass();
			return;
		}
		if (isTextEntryTarget(event.target)) return;

		const target = eventElement(event);
		if (!target || !stage.contains(target)) return;

		session = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			lastX: event.clientX,
			lastY: event.clientY,
			started: false,
		};
		// This capture listener runs before canvas selection and object dragging.
		// Avoid text selection or moving canvas focus; retain activation for
		// buttons and links until movement proves this is a pan.
		if (!(event.target instanceof Element) || !event.target.closest(nativeActivationSelector)) {
			event.preventDefault();
		}
		event.stopImmediatePropagation();
	};

	const onPointerMove = (event: PointerEvent) => {
		const current = session;
		if (!current || event.pointerId !== current.pointerId) return;
		if (!spaceHeld || !canPan()) {
			updateReadyClass();
			return;
		}

		if (!current.started) {
			if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < 3) return;
			current.started = true;
			stage.classList.add('is-panning');
			try {
				stage.setPointerCapture(event.pointerId);
			} catch {
				// Window listeners still track the drag if capture is unavailable.
			}
			if (deferredButtonActivation) {
				cancelDeferredButtonActivation = true;
				if (document.activeElement === deferredButtonActivation) deferredButtonActivation.blur();
			}
		}
		event.preventDefault();
		event.stopPropagation();

		const dx = event.clientX - current.lastX;
		const dy = event.clientY - current.lastY;
		current.lastX = event.clientX;
		current.lastY = event.clientY;
		if (dx || dy) onPan(dx, dy);
	};

	const onPointerUp = (event: PointerEvent) => {
		if (!session || event.pointerId !== session.pointerId) return;
		const didPan = session.started;
		if (didPan) {
			event.preventDefault();
			event.stopPropagation();
		}
		clearSession(true, didPan);
	};

	const onPointerCancel = (event: PointerEvent) => {
		if (!session || event.pointerId !== session.pointerId) return;
		event.preventDefault();
		event.stopPropagation();
		clearSession(true, false);
	};

	const onLostPointerCapture = (event: PointerEvent) => {
		if (!session || event.pointerId !== session.pointerId) return;
		clearSession(false, false);
	};

	const onWindowBlur = () => {
		spaceHeld = false;
		deferredButtonActivation = null;
		cancelDeferredButtonActivation = false;
		updateReadyClass();
		clearSession(true, false);
	};

	const onClick = (event: MouseEvent) => {
		if (suppressedClickPointerId === null || event.detail === 0) return;
		const pointerId = 'pointerId' in event ? (event as PointerEvent).pointerId : null;
		if (pointerId !== null && pointerId !== suppressedClickPointerId) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		suppressedClickPointerId = null;
	};

	window.addEventListener('keydown', onKeyDown, true);
	window.addEventListener('keyup', onKeyUp, true);
	window.addEventListener('blur', onWindowBlur);
	window.addEventListener('pointermove', onPointerMove, true);
	window.addEventListener('pointerup', onPointerUp, true);
	window.addEventListener('pointercancel', onPointerCancel, true);
	stage.addEventListener('pointerdown', onPointerDown, true);
	stage.addEventListener('lostpointercapture', onLostPointerCapture);
	stage.addEventListener('click', onClick, true);
}
