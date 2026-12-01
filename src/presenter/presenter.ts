type ViewTransitionStarter = (this: Document, update: () => void) => { ready: Promise<void>; finished: Promise<void> };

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
			counter.textContent = `${currentIndex + 1} / ${slides.length}${title ? ` · ${title}` : ''}`;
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

	function changeSlide(index: number, pushHistory = true) {
		if (index < 0 || index >= slides.length || index === currentIndex) return;
		const target = slides[index];
		const transitionSlide = slides[Math.max(currentIndex, index)];
		const transitionType = transitionSlide.dataset.transition ?? 'none';
		const motionAllowed = !reducedMotion();
		const startViewTransition = (document as unknown as { startViewTransition?: ViewTransitionStarter }).startViewTransition;
		const useNativeMove = transitionType === 'magic-move' && motionAllowed && typeof startViewTransition === 'function';
		const apply = () => setActive(index);

		if (useNativeMove) {
			try {
				const transition = startViewTransition!.call(document, apply);
				void transition.ready.catch(() => {
					apply();
					if (!reducedMotion()) target.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: 260, easing: 'ease-out' });
				});
			} catch {
				apply();
			}
		} else {
			apply();
			if (motionAllowed && transitionType !== 'none') {
				target.animate([{ opacity: 0.2 }, { opacity: 1 }], {
					duration: transitionType === 'fade' ? 320 : 260,
					easing: 'ease-out',
				});
			}
		}

		if (pushHistory) history.pushState(null, '', `#${encodeURIComponent(target.dataset.slideId ?? '')}`);
	}

	function isInteractiveTarget(target: EventTarget | null) {
		return target instanceof HTMLElement && Boolean(target.closest('input, textarea, select, button, a, [contenteditable="true"], [data-keyboard-capture]'));
	}

	previousButton?.addEventListener('click', () => changeSlide(currentIndex - 1));
	nextButton?.addEventListener('click', () => changeSlide(currentIndex + 1));
	fullscreenButton?.addEventListener('click', () => {
		if (!document.fullscreenElement) void presenter?.requestFullscreen();
		else void document.exitFullscreen();
	});

	document.addEventListener('keydown', (event) => {
		if (isInteractiveTarget(event.target) || event.altKey || event.ctrlKey || event.metaKey) return;
		if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(event.key)) {
			event.preventDefault();
			changeSlide(currentIndex + 1);
		} else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(event.key)) {
			event.preventDefault();
			changeSlide(currentIndex - 1);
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
	const hashIndex = indexFromHash();
	if (hashIndex >= 0) setActive(hashIndex);
	updateScale();
	updateControls();
	window.addEventListener('pagehide', () => resizeObserver?.disconnect(), { once: true });
}
