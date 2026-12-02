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
	// Puts back the transition names that an unfinished text-only transition assigned.
	let restorePendingTextNames: (() => void) | undefined;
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
			restorePendingTextNames?.();
			const restoreTextNames = transitionType === 'text-only'
				? trackPendingTextNames(limitViewTransitionToSharedText(slides[currentIndex]!, target))
				: () => undefined;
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

	function trackPendingTextNames(restore: () => void) {
		let restored = false;
		const restoreOnce = () => {
			if (restored) return;
			restored = true;
			restore();
			if (restorePendingTextNames === restoreOnce) restorePendingTextNames = undefined;
		};
		restorePendingTextNames = restoreOnce;
		return restoreOnce;
	}

	function limitViewTransitionToSharedText(fromSlide: HTMLElement, toSlide: HTMLElement) {
		const originals = new Map<HTMLElement, { value: string; priority: string }>();
		const remember = (element: HTMLElement) => {
			if (!originals.has(element)) {
				originals.set(element, {
					value: element.style.getPropertyValue('view-transition-name'),
					priority: element.style.getPropertyPriority('view-transition-name'),
				});
			}
		};
		for (const slide of [fromSlide, toSlide]) {
			const elements = [slide, ...slide.querySelectorAll<HTMLElement>('*')];
			for (const element of elements) {
				if (!element.style.getPropertyValue('view-transition-name')) continue;
				remember(element);
				element.style.setProperty('view-transition-name', 'none');
			}
		}

		const textObjects = (slide: HTMLElement) => [...slide.querySelectorAll<HTMLElement>('[data-editable-text="true"], [data-text-target]')]
			.map((element) => ({
				element,
				id: element.dataset.objectId,
				markdown: Boolean(element.dataset.textTarget),
				text: normalizeTransitionText(element.textContent ?? ''),
			}));
		const fromText = textObjects(fromSlide);
		const toText = textObjects(toSlide);
		const matchedFrom = new Set<HTMLElement>();
		const matchedTo = new Set<HTMLElement>();
		const stableObjects = (objects: typeof fromText) => {
			const byId = new Map<string, typeof fromText[number]>();
			const duplicates = new Set<string>();
			for (const object of objects) {
				if (!object.id) continue;
				if (byId.has(object.id)) {
					byId.delete(object.id);
					duplicates.add(object.id);
				} else if (!duplicates.has(object.id)) byId.set(object.id, object);
			}
			return byId;
		};
		const fromById = stableObjects(fromText);
		const toById = stableObjects(toText);
		for (const [id, fromObject] of fromById) {
			const toObject = toById.get(id);
			if (!toObject || textSimilarity(fromObject.text, toObject.text) < 0.84) continue;
			assignTextTransitionName(`id:${id}`, fromObject.element, toObject.element);
			matchedFrom.add(fromObject.element);
			matchedTo.add(toObject.element);
		}

		const fromMarkdown = fromText.filter((object) => object.markdown && !matchedFrom.has(object.element) && object.text);
		const toMarkdown = toText.filter((object) => object.markdown && !matchedTo.has(object.element) && object.text);
		for (const [fromObject, toObject] of uniqueTextMatches(fromMarkdown, toMarkdown)) {
			const key = `markdown:${fromText.indexOf(fromObject)}`;
			assignTextTransitionName(key, fromObject.element, toObject.element);
		}

		function assignTextTransitionName(key: string, fromElement: HTMLElement, toElement: HTMLElement) {
			const name = `mktext-${Array.from(key, (character) => character.codePointAt(0)!.toString(16)).join('-')}`;
			remember(fromElement);
			remember(toElement);
			fromElement.style.setProperty('view-transition-name', name);
			toElement.style.setProperty('view-transition-name', name);
		}

		return () => {
			for (const [element, original] of originals) {
				if (original.value) element.style.setProperty('view-transition-name', original.value, original.priority);
				else element.style.removeProperty('view-transition-name');
			}
		};
	}

	function normalizeTransitionText(text: string) {
		return text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
	}

	function textSimilarity(left: string, right: string) {
		if (!left || !right) return 0;
		if (left === right) return 1;
		const leftChars = Array.from(left);
		const rightChars = Array.from(right);
		if (Math.min(leftChars.length, rightChars.length) < 4) return 0;
		const bigrams = (characters: string[]) => new Set(characters.slice(1).map((character, index) => `${characters[index]}${character}`));
		const leftBigrams = bigrams(leftChars);
		const rightBigrams = bigrams(rightChars);
		let shared = 0;
		for (const bigram of leftBigrams) if (rightBigrams.has(bigram)) shared++;
		return (2 * shared) / (leftBigrams.size + rightBigrams.size);
	}

	function uniqueTextMatches<T extends { text: string }>(from: T[], to: T[]): Array<[T, T]> {
		const minimumSimilarity = 0.84;
		const minimumLead = 0.06;
		const similarities = from.map((left) => to.map((right) => textSimilarity(left.text, right.text)));
		const best = (scores: number[]) => {
			const ranking = scores.map((score, index) => ({ score, index })).sort((a, b) => b.score - a.score);
			if (!ranking.length || ranking[0]!.score < minimumSimilarity ||
				(ranking[1] && ranking[0]!.score - ranking[1].score < minimumLead)) return undefined;
			return ranking[0]!.index;
		};
		const fromBest = similarities.map((scores) => best(scores));
		const toBest = to.map((_, toIndex) => best(similarities.map((scores) => scores[toIndex]!)));
		return from.flatMap((left, fromIndex) => {
			const toIndex = fromBest[fromIndex];
			return toIndex !== undefined && toBest[toIndex] === fromIndex ? [[left, to[toIndex]!] as [T, T]] : [];
		});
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
