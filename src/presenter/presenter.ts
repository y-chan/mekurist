import 'katex/dist/katex.min.css';
import '../styles/tokens.css';
import '../styles/slides.css';
import './presenter.css';
import { prepareSlideMorph } from './text-morph';

type ViewTransitionStarter = (this: Document, update: () => void) => {
	ready: Promise<void>;
	finished: Promise<void>;
	skipTransition(): void;
};

const presenter = document.querySelector<HTMLElement>('.presenter');
if (presenter) {
	const slides = Array.from(presenter.querySelectorAll<HTMLElement>('.presenter-slide'));
	const canvasWidth = Number(presenter.dataset.width) || 1280;
	const canvasHeight = Number(presenter.dataset.height) || 720;
	const counter = presenter.querySelector<HTMLElement>('[data-slide-counter]');
	const previousButton = presenter.querySelector<HTMLButtonElement>('[data-action="previous"]');
	const nextButton = presenter.querySelector<HTMLButtonElement>('[data-action="next"]');
	const fullscreenButton = presenter.querySelector<HTMLButtonElement>('[data-action="fullscreen"]');
	let currentIndex = Math.max(0, slides.findIndex((slide) => slide.classList.contains('is-active')));
	let resizeObserver: ResizeObserver | undefined;
	// Puts back the names and text spans that an unfinished Magic Move transition added.
	let restorePendingMorph: (() => void) | undefined;
	// Shows the slide of a view transition that has not run its update yet, and skips that transition.
	let finishPendingSlideChange: (() => void) | undefined;

	const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
	const indexFromHash = () => {
		let slideId = location.hash.slice(1);
		if (!slideId) return 0;
		try { slideId = decodeURIComponent(slideId); } catch { /* Ignore malformed fragments. */ }
		return slides.findIndex((slide) => slide.dataset.slideId === slideId);
	};

	function updateScale() {
		const viewport = presenter?.querySelector<HTMLElement>('.presenter-viewport');
		if (!viewport) return;
		const scale = Math.min(viewport.clientWidth / canvasWidth, viewport.clientHeight / canvasHeight);
		viewport.style.setProperty('--present-scale', String(scale));
	}

	function updateControls() {
		const active = slides[currentIndex];
		if (counter) {
			const title = active?.dataset.slideTitle;
			// Skipped slides are not in the page, so this counts presented slides only.
			counter.textContent = `${slides.length ? currentIndex + 1 : 0} / ${slides.length}${title ? ` · ${title}` : ''}`;
		}
		if (previousButton) previousButton.disabled = currentIndex <= 0;
		if (nextButton) nextButton.disabled = currentIndex >= slides.length - 1;
	}

	function setActive(index: number) {
		currentIndex = index;
		slides.forEach((slide, slideIndex) => {
			const active = slideIndex === index;
			slide.classList.toggle('is-active', active);
			slide.setAttribute('aria-hidden', String(!active));
		});
		updateControls();
		updateScale();
	}

	function changeSlideBy(offset: number) {
		// Count from the slide that the last key press or click asked for, even if its update is still waiting.
		finishPendingSlideChange?.();
		changeSlide(currentIndex + offset);
	}

	function changeSlide(index: number, pushHistory = true) {
		finishPendingSlideChange?.();
		if (index < 0 || index >= slides.length || index === currentIndex) return;
		const target = slides[index];
		const transitionSlide = slides[Math.max(currentIndex, index)];
		// Transitions are designed between neighbors; a jump over other slides changes directly.
		const adjacent = Math.abs(index - currentIndex) === 1;
		const transitionType = adjacent ? transitionSlide.dataset.transition ?? 'none' : 'none';
		const motionAllowed = !reducedMotion();
		const startViewTransition = (document as unknown as { startViewTransition?: ViewTransitionStarter }).startViewTransition;
		const useNativeMove = (transitionType === 'magic-move' || transitionType === 'text-only') && motionAllowed && typeof startViewTransition === 'function';
		let applied = false;
		const apply = () => {
			if (applied) return;
			applied = true;
			finishPendingSlideChange = undefined;
			setActive(index);
		};

		if (useNativeMove) {
			// A transition started before the previous one finishes would otherwise read that
			// transition's temporary names as originals and restore them afterwards.
			restorePendingMorph?.();
			const restoreTextNames = trackPendingMorph(prepareSlideMorph(slides[currentIndex]!, target, {
				textOnly: transitionType === 'text-only',
				forward: index > currentIndex,
			}));
			let superseded = false;
			const fallBack = () => {
				restoreTextNames();
				if (superseded) return;
				apply();
				if (transitionType === 'magic-move' && !reducedMotion()) {
					target.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: 260, easing: 'ease-out' });
				}
			};
			try {
				const transition = startViewTransition!.call(document, apply);
				if (!applied) finishPendingSlideChange = () => {
					superseded = true;
					apply();
					transition.skipTransition();
				};
				void transition.finished.then(restoreTextNames, restoreTextNames);
				void transition.ready.catch(fallBack);
			} catch {
				fallBack();
			}
		} else {
			apply();
			if (motionAllowed && transitionType !== 'none' && transitionType !== 'text-only') {
				target.animate([{ opacity: 0.2 }, { opacity: 1 }], {
					duration: transitionType === 'fade' ? 320 : 260,
					easing: 'ease-out',
				});
			}
		}

		if (pushHistory) history.pushState(null, '', `#${encodeURIComponent(target.dataset.slideId ?? '')}`);
	}

	function trackPendingMorph(restore: () => void) {
		let restored = false;
		const restoreOnce = () => {
			if (restored) return;
			restored = true;
			restore();
			if (restorePendingMorph === restoreOnce) restorePendingMorph = undefined;
		};
		restorePendingMorph = restoreOnce;
		return restoreOnce;
	}

	function isInteractiveTarget(target: EventTarget | null) {
		return target instanceof HTMLElement && Boolean(target.closest('input, textarea, select, button, a, [contenteditable="true"], [data-keyboard-capture]'));
	}

	previousButton?.addEventListener('click', () => changeSlideBy(-1));
	nextButton?.addEventListener('click', () => changeSlideBy(1));
	fullscreenButton?.addEventListener('click', () => {
		if (!document.fullscreenElement) void presenter?.requestFullscreen();
		else void document.exitFullscreen();
	});

	document.addEventListener('keydown', (event) => {
		if (isInteractiveTarget(event.target) || event.altKey || event.ctrlKey || event.metaKey) return;
		if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(event.key)) {
			event.preventDefault();
			changeSlideBy(1);
		} else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(event.key)) {
			event.preventDefault();
			changeSlideBy(-1);
		} else if (event.key === 'Home') {
			event.preventDefault();
			changeSlide(0);
		} else if (event.key === 'End') {
			event.preventDefault();
			changeSlide(slides.length - 1);
		} else if (event.key.toLowerCase() === 'f') {
			event.preventDefault();
			if (!document.fullscreenElement) void presenter?.requestFullscreen();
			else void document.exitFullscreen();
		}
	});

	window.addEventListener('popstate', () => {
		const index = indexFromHash();
		if (index >= 0) changeSlide(index, false);
	});
	window.addEventListener('resize', updateScale);
	if ('ResizeObserver' in window) {
		resizeObserver = new ResizeObserver(updateScale);
		const viewport = presenter.querySelector<HTMLElement>('.presenter-viewport');
		if (viewport) resizeObserver.observe(viewport);
	}

	setActive(currentIndex);
	// A hash naming a skipped or unknown slide finds nothing and keeps the first slide.
	const hashIndex = indexFromHash();
	if (hashIndex >= 0) setActive(hashIndex);
	updateScale();
	updateControls();
	window.addEventListener('pagehide', () => resizeObserver?.disconnect(), { once: true });
}
