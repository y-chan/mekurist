import 'katex/dist/katex.min.css';
import '../styles/tokens.css';
import '../styles/slides.css';
import '../styles/editor.css';
import type {
	CanvasSnapshot, LayoutObject, MasterElement, MasterSettings, Project, Slide, SlideLayout as Layout, SlideSettings, ThemeSettings, Transition,
} from '../../packages/core/project';
import { aspectRatioLabel, canvasPresets, isCanvasDimension, type CanvasPolicy } from '../../packages/core/canvas';
import { dropLoneGroups, groupMemberIds, nextGroupId } from '../../packages/core/groups';
import { resolveTheme, slideLayouts, themePresets } from '../../packages/renderer/design';
import type { InlineTextRun } from '../../packages/core/text-format';
import { attachCanvasPan } from './canvas-pan';
import { bindTablist, bindToolbar, formatShortcut } from './command-bar';
import { createContextMenu, type ContextMenuEntry } from './context-menu';
import { insertRichText, mountRichText, readRichText } from './rich-text';
import { snapBox, type SnapResult } from './snapping';
import { listBackspace, listEnter, listIndent, listLineBreak, listOutdent, parseListLine, type ListEdit } from '../../packages/core/list-lines';
import { lineEndpoints, moveLineEndpoint, resizeLineBox, type LineBox, type LineEnd } from './line-geometry';
import {
	cropFromView,
	cropViewFrom,
	cropZoom,
	MAX_CROP_ZOOM,
	panCropView,
	storedCrop,
	toFrameAxes,
	uncroppedBox,
	zoomCropView,
	type CropView,
	type FrameBox,
	type Size,
} from './crop-geometry';
import {
	CROP_FRAME_CLIP_STYLE,
	CROP_FRAME_STYLE,
	CROP_PROPERTIES,
	CROPPED_IMAGE_STYLE,
	cropVariables,
	effectiveCrop,
	IMAGE_ONLY_ATTRIBUTES,
	sameCrop,
	type ImageCrop,
} from '../../packages/sdk/crop';
import {
	DEFAULT_LINE_DASH,
	DEFAULT_LINE_HEAD,
	DEFAULT_LINE_WIDTH,
	isLineComponent,
	isLineDash,
	isLineHead,
	lineBoxHeight,
	LINE_STYLE_PROPERTY,
	LINE_WIDTH_PROPERTY,
	parseLineWidth,
	type LineHead,
} from '../../packages/sdk/line';
import { verticalAlignContent, type VerticalAlign } from '../../packages/sdk/vertical-align';

type SlideState = {
	slide: Slide;
	revision: string;
	baseLayout: Layout;
	draft: Layout;
	dirty: boolean;
	epoch: number;
	saving: boolean;
	queued: boolean;
	conflict: boolean;
	savePromise?: Promise<void>;
	saveTimer?: number;
	remoteSlide?: Slide;
	lastError?: string;
	/** The layout as of the last undo step, used to record the next one. */
	historyBase: Layout;
	historyTimer?: number;
};
type Box = { x: number; y: number; width: number; height: number };
type DragState = {
	slide: SlideState;
	mode: 'move' | 'resize' | 'endpoint';
	pointerId: number;
	objectId: string;
	startX: number;
	startY: number;
	box: Box;
	canvasBox: Box;
	targets: Box[];
	canvas: HTMLElement;
	started: boolean;
	/** Other selected objects that move with the dragged one. */
	group: { id: string; box: Box; position: { x: number; y: number } }[];
	/** Images keep their aspect ratio unless Shift is held. */
	keepAspect: boolean;
	/** The line endpoint being dragged and the line's box when the drag started. */
	line?: { end: LineEnd; box: LineBox; point: { x: number; y: number } };
};
/** Crop editing of one image: the frame stays put while the image is panned and zoomed behind it. */
type CropEditSession = {
	slideId: string;
	objectId: string;
	element: HTMLElement;
	natural: Size;
	box: FrameBox;
	/** The saved crop when editing started. */
	original?: ImageCrop;
	initial: CropView;
	view: CropView;
	overlay: HTMLElement;
	pan?: { pointerId: number; x: number; y: number; view: CropView; scale: number };
};
type TextEditSession = {
	slideId: string;
	objectId: string;
	object: HTMLElement;
	input?: HTMLTextAreaElement | HTMLDivElement;
	revision?: string;
	saving: boolean;
	afterSave?: () => void;
	outsidePointerDown?: { x: number; y: number };
};

const TRACKPAD_PINCH_GAIN = 3;
const root = document.querySelector<HTMLElement>('#mekurist-editor');
if (!root) throw new Error('Mekurist editor root is missing.');

const basePath = root.dataset.base || '/';
const api = (path: string) => `${basePath.replace(/\/$/, '')}/${path.replace(/^\//, '')}`;
const $ = <T extends HTMLElement>(selector: string) => {
	const element = document.querySelector<T>(selector);
	if (!element) throw new Error(`Editor element not found: ${selector}`);
	return element;
};

const slideList = $('#slide-list');
const addSlideButton = $<HTMLButtonElement>('#add-slide');
const duplicateSlideButton = $<HTMLButtonElement>('#duplicate-slide');
const slideFrame = $('#slide-frame');
const viewport = $('#slide-viewport');
const stageArea = $('#stage-area');
const stageEmpty = $('#stage-empty');
const slideLoading = $('#slide-loading');
const saveLabel = $('#save-label');
const saveState = $('#save-state');
const conflictBanner = $('#conflict-banner');
const objectProperties = $('#object-properties');
const noSelection = $('#no-selection');
const objectList = document.querySelector<HTMLElement>('#object-list');
const objectListEmpty = document.querySelector<HTMLElement>('#object-list-empty');
const slideProperties = $('#slide-properties');
const slideTransitionSelect = $('#slide-transition') as HTMLSelectElement;
const presentLink = $('#present-link') as HTMLAnchorElement;
const toast = $('#toast');
const textEditHint = $('#text-edit-hint');
const textStatus = $('#text-editor-status');
const textError = $('#text-editor-error');

let project: Project | null = null;
let currentId = '';
let selectedObjectId = '';
/** Movable objects selected together with the primary selection. */
let extraSelection: string[] = [];
/**
 * The group whose members are selected one at a time, after a double-click or
 * ⌥-click on a member. Clicking a member of any other group selects that group.
 */
let enteredGroup: string | undefined;
let zoom = 0;
let fitScale = 0.5;
let webkitGestureStartScale: number | undefined;
let physicalControlDown = false;
let panX = 0;
let panY = 0;
let drag: DragState | null = null;
let toastTimer = 0;
let lastRenderRequest = 0;
/** The latest render that has not reached the stage yet, and the slide that was current when it started. */
let pendingRender: { request: number; slideId: string; fromId: string } | undefined;
let renderSpinnerTimer = 0;
/** Renders faster than this switch without any loading indicator. */
const renderSpinnerDelay = 250;
let textEdit: TextEditSession | undefined;
let cropEdit: CropEditSession | undefined;
let slideMutation = false;
let objectListFocusId: string | undefined;
let pressedObjectButton: HTMLButtonElement | undefined;
const objectButtons = new Map<string, HTMLButtonElement>();
const slideStates = new Map<string, SlideState>();
const thumbnailHtml = new Map<string, string>();
const canvasObjectSelector = '[data-object-id], [data-text-target]';
const lineSelector = '[data-mekurist-component="Line"][data-object-id], [data-mekurist-component="Arrow"][data-object-id]';
const isLineElement = (element: Element | null | undefined): element is HTMLElement => Boolean(element?.matches(lineSelector));
/** Images: a standard Image (a plain `<img>`, or a frame around one when cropped) or any other `<img>`. */
const imageSelector = '[data-mekurist-component="Image"], img';
/** Images that can be cropped: standard Image components with an object ID. */
const croppableSelector = '[data-mekurist-component="Image"][data-object-id]';
const isImageElement = (element: Element | null | undefined): boolean => Boolean(element?.matches(imageSelector));
/** The `<img>` of an image object, inside its crop frame if it has one. */
const innerImage = (element: HTMLElement) => (element instanceof HTMLImageElement ? element : element.querySelector('img'));
const textObjectSelector = '[data-object-id][data-editable-text], [data-text-target]';
const canvasObjectId = (element: HTMLElement | null | undefined) => element?.dataset.objectId ?? element?.dataset.textTarget;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const currentState = () => currentId ? slideStates.get(currentId) : undefined;
const currentSlide = () => currentState()?.slide;
const currentLayout = () => currentState()?.draft;

function emptyLayout(layout?: Partial<Layout>): Layout {
	return { version: 1, objects: clone(layout?.objects || {}) };
}

function normalizeProject(input: Project): Project {
	return {
		...input,
		width: Number(input.width) || 1920,
		height: Number(input.height) || 1080,
		slides: (input.slides || []).map((slide) => ({
			...slide,
			layout: emptyLayout(slide.layout),
		})),
	};
}

function installProject(nextProject: Project, savedTextSlideId?: string) {
	project = normalizeProject(nextProject);
	for (const slide of project.slides) {
		const state = slideStates.get(slide.id);
		if (!state) {
			const layout = emptyLayout(slide.layout);
			slideStates.set(slide.id, {
				slide,
				revision: slide.revision,
				baseLayout: clone(layout),
				draft: clone(layout),
				dirty: false,
				epoch: 0,
				saving: false,
				queued: false,
				conflict: false,
				historyBase: clone(layout),
			});
		} else if (state.slide.revision !== slide.revision) {
			// The text endpoint leaves the layout file alone. Keep the draft if the
			// returned layout still matches the one we started from.
			const ownTextEdit = slide.id === savedTextSlideId &&
				JSON.stringify(slide.layout) === JSON.stringify(state.slide.layout);
			if (state.dirty && !ownTextEdit) {
				// Source edits may remove or rename managed IDs, so any newer revision
				// conflicts with an unsaved layout draft.
				state.conflict = true;
				state.remoteSlide = slide;
			} else {
				const incomingLayout = emptyLayout(slide.layout);
				state.slide = slide;
				state.revision = slide.revision;
				state.baseLayout = clone(incomingLayout);
				if (!state.dirty) {
					state.draft = clone(incomingLayout);
					state.historyBase = clone(incomingLayout);
				}
				state.conflict = false;
				state.remoteSlide = undefined;
			}
		}
	}
	for (const id of slideStates.keys()) {
		if (!project.slides.some((slide) => slide.id === id)) slideStates.delete(id);
	}
	$('#project-title').textContent = project.title || 'Untitled presentation';
	$('#slide-count').textContent = String(project.slides.length).padStart(2, '0');
	$('#slide-dimensions').textContent = `${project.width} × ${project.height}`;
	$('#stage-caption-text').textContent = `${aspectRatioLabel(project.width, project.height)} · ${project.width} × ${project.height}`;
	root!.style.setProperty('--slide-aspect', `${project.width} / ${project.height}`);
	if (!currentId && project.slides.length) currentId = project.slides[0].id;
	if (currentId && !project.slides.some((slide) => slide.id === currentId)) currentId = project.slides[0]?.id || '';
	updateSlideChrome();
}

function renderSlideList() {
	if (!project) return;
	const restoreFocus = slideList.contains(document.activeElement);
	slideList.replaceChildren();
	project.slides.forEach((slide, index) => {
		const button = document.createElement('button');
		button.type = 'button';
		button.className = `slide-card${slide.id === currentId ? ' is-active' : ''}${slide.skip ? ' is-skipped' : ''}`;
		button.dataset.slideId = slide.id;
		button.tabIndex = slide.id === currentId ? 0 : -1;
		button.setAttribute('role', 'option');
		button.setAttribute('aria-selected', String(slide.id === currentId));
		const textPreview = slide.source
			.replace(/^---[\s\S]*?---\s*/m, '')
			.replace(/<[^>]+>/g, ' ')
			.replace(/[#>*_`]/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		const preview = document.createElement('span');
		preview.className = 'slide-thumbnail';
		preview.innerHTML = `<span class="thumbnail-placeholder"><span class="thumbnail-kicker">${String(index + 1).padStart(2, '0')} / MEKURIST</span><strong></strong><i></i><b></b></span>`;
		preview.querySelector('strong')!.textContent = slide.title || textPreview.split(/[.!?]/)[0] || `Slide ${index + 1}`;
		const livePreview = document.createElement('span');
		livePreview.className = 'slide-thumbnail-live';
		livePreview.setAttribute('aria-hidden', 'true');
		livePreview.inert = true;
		preview.append(livePreview);
		const caption = document.createElement('span');
		caption.className = 'slide-card-caption';
		caption.innerHTML = `<span class="slide-number">${String(index + 1).padStart(2, '0')}</span><strong></strong>`;
		caption.querySelector('strong')!.textContent = slide.title || `Untitled slide ${index + 1}`;
		if (slide.skip) {
			// Visible text, so it is also part of the card's accessible name.
			const badge = document.createElement('span');
			badge.className = 'slide-skip-badge';
			badge.textContent = 'Skipped';
			badge.title = 'Not shown in the presentation';
			caption.append(badge);
		}
		button.append(preview, caption);
		button.draggable = true;
		button.addEventListener('click', () => void selectSlide(slide.id));
		button.addEventListener('dragstart', (event) => {
			if (!event.dataTransfer || slideMutation) {
				event.preventDefault();
				return;
			}
			draggedSlideId = slide.id;
			event.dataTransfer.effectAllowed = 'move';
			event.dataTransfer.setData('text/plain', slide.title || slide.id);
			button.classList.add('is-dragging');
		});
		button.addEventListener('dragend', () => {
			draggedSlideId = undefined;
			button.classList.remove('is-dragging');
			clearSlideDropIndicator();
		});
		slideList.append(button);
		void renderThumbnail(slide, preview, livePreview);
	});
	if (restoreFocus) {
		slideList.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
	}
}

let draggedSlideId: string | undefined;

function clearSlideDropIndicator() {
	slideList.querySelectorAll('.drop-before, .drop-after').forEach((card) => card.classList.remove('drop-before', 'drop-after'));
}

/** Where a dragged slide would land: the index it takes after the move. */
function slideDropTarget(event: DragEvent) {
	const cards = [...slideList.querySelectorAll<HTMLElement>('.slide-card')];
	if (!cards.length || !draggedSlideId || !project) return undefined;
	let before = cards.findIndex((card) => {
		const rect = card.getBoundingClientRect();
		return event.clientY < rect.top + rect.height / 2;
	});
	if (before < 0) before = cards.length;
	const from = project.slides.findIndex((slide) => slide.id === draggedSlideId);
	return { before, cards, toIndex: before > from ? before - 1 : before };
}

slideList.addEventListener('dragover', (event) => {
	const target = slideDropTarget(event);
	if (!target) return;
	event.preventDefault();
	event.dataTransfer!.dropEffect = 'move';
	clearSlideDropIndicator();
	if (target.before < target.cards.length) target.cards[target.before].classList.add('drop-before');
	else target.cards.at(-1)?.classList.add('drop-after');
});
slideList.addEventListener('dragleave', (event) => {
	if (!slideList.contains(event.relatedTarget as Node | null)) clearSlideDropIndicator();
});
slideList.addEventListener('drop', (event) => {
	const target = slideDropTarget(event);
	const id = draggedSlideId;
	clearSlideDropIndicator();
	if (!target || !id) return;
	event.preventDefault();
	whenTextIdle(() => void moveSlideTo(id, target.toIndex));
});

async function renderThumbnail(slide: Slide, preview: HTMLElement, target: HTMLElement) {
	// Theme, master and page numbers also change a slide's picture. Page numbers count presented slides only.
	const slides = project?.slides ?? [];
	const index = slides.findIndex((candidate) => candidate.id === slide.id);
	const page = slides.slice(0, Math.max(index, 0)).filter((candidate) => !candidate.skip).length;
	const total = slides.filter((candidate) => !candidate.skip).length;
	const key = `${slide.id}@${slide.revision}@${project?.settingsRevision}@${index}:${page}/${total}`;
	try {
		let html = thumbnailHtml.get(key);
		if (!html) {
			const response = await fetch(`${api('api/render')}?id=${encodeURIComponent(slide.id)}`, { cache: 'no-store' });
			if (!response.ok) return;
			html = await response.text();
			thumbnailHtml.set(key, html);
		}
		const card = target.closest<HTMLElement>('.slide-card');
		if (!target.isConnected || card?.dataset.slideId !== slide.id) return;
		const parsed = new DOMParser().parseFromString(html, 'text/html');
		const canvas = parsed.querySelector<HTMLElement>('.slide-canvas');
		if (!canvas) return;
		parsed.head.querySelectorAll('style, link[rel="stylesheet"]').forEach(ensureRenderStyle);
		const width = project?.width || 1920;
		const height = project?.height || 1080;
		canvas.style.width = `${width}px`;
		canvas.style.height = `${height}px`;
		canvas.style.position = 'absolute';
		canvas.style.left = '0';
		canvas.style.top = '0';
		canvas.style.transformOrigin = 'top left';
		const scale = preview.clientWidth / width;
		canvas.style.transform = `scale(${scale})`;
		canvas.querySelectorAll('a, button, input, video, audio').forEach((element) => {
			if (element instanceof HTMLElement) element.tabIndex = -1;
		});
		target.replaceChildren(canvas.cloneNode(true));
		preview.classList.add('has-live-render');
	} catch {
		// A missing or temporarily invalid preview keeps the title-based fallback.
	}
}

function updateSlideActions() {
	addSlideButton.disabled = !project || slideMutation;
	duplicateSlideButton.disabled = !currentState() || slideMutation;
	for (const button of document.querySelectorAll<HTMLButtonElement>('[data-insert]')) button.disabled = !currentState() || slideMutation;
	if (document.querySelector('#undo-button')) updateHistoryButtons();
	updateCommandBars();
}

function updateSlideChrome() {
	updateSlideActions();
	if (!project) return;
	const index = project.slides.findIndex((slide) => slide.id === currentId);
	const slide = currentSlide();
	if (!slide) {
		lastRenderRequest++;
		endRenderPending();
		slideFrame.hidden = true;
		viewport.replaceChildren();
		clearObjectList();
		renderObjectList();
		renderSlideList();
		stageEmpty.hidden = false;
		stageEmpty.innerHTML = '<strong>No slides yet</strong><p>Choose Add slide to begin.</p>';
		$('#active-slide-title').textContent = 'No slide selected';
		$('#active-index').textContent = '—';
		presentLink.href = api('present/');
		return;
	}
	$('#active-slide-title').textContent = slide.title || `Slide ${index + 1}`;
	$('#active-index').textContent = String(index + 1).padStart(2, '0');
	presentLink.href = presenterUrl(slide.id);
	renderSlideList();
	updateConflictBanner();
	updateSaveStatus();
}

function updateConflictBanner() {
	const state = currentState();
	conflictBanner.hidden = !state?.conflict;
}

function updateSaveStatus(state = currentState()) {
	saveState.classList.toggle('is-saving', Boolean(state?.saving));
	saveState.classList.toggle('is-dirty', Boolean(state?.dirty && !state?.saving && !state?.conflict));
	saveState.classList.toggle('has-conflict', Boolean(state?.conflict));
	if (!state) saveLabel.textContent = 'Connecting';
	else if (state.conflict) saveLabel.textContent = 'Conflict';
	else if (state.saving) saveLabel.textContent = 'Saving';
	else if (state.lastError) saveLabel.textContent = 'Offline';
	else if (state.dirty) saveLabel.textContent = 'Unsaved';
	else saveLabel.textContent = 'Saved';
	const saveButton = $('#save-button') as HTMLButtonElement;
	saveButton.disabled = textEdit ? !textEdit.revision || textEdit.saving : !state?.dirty || state.saving || state.conflict;
	updateTextEditHint();
}

async function fetchProject(): Promise<Project> {
	const response = await fetch(api('api/project'), { cache: 'no-store' });
	const body = await response.json();
	if (!response.ok || body.error) throw new Error(body.error || 'Could not read the project.');
	return body as Project;
}

async function refreshProject() {
	if (textEdit || slideMutation || [...slideStates.values()].some((state) => state.saving)) return;
	const previous = project;
	try {
		const latest = await fetchProject();
		if (textEdit || slideMutation || project !== previous || [...slideStates.values()].some((state) => state.saving)) return;
		if (project && latest.title === project.title && latest.width === project.width && latest.height === project.height &&
			latest.settingsRevision === project.settingsRevision &&
			latest.slides.length === project.slides.length && latest.slides.every((slide, index) =>
				slide.id === project?.slides[index].id && slide.revision === project.slides[index].revision)) return;
		const oldCurrentRevision = currentState()?.revision;
		const oldSettingsRevision = project?.settingsRevision;
		const oldPosition = project?.slides.findIndex((slide) => slide.id === currentId);
		const oldCount = project?.slides.length;
		const previousRevisions = new Map([...slideStates].map(([id, state]) => [id, state.revision]));
		installProject(latest);
		for (const [id, revision] of previousRevisions) {
			if (slideStates.get(id)?.revision !== revision) dropHistory(id);
		}
		if (latest.settingsRevision !== oldSettingsRevision) dropHistory(PRESENTATION_HISTORY);
		const newState = currentState();
		const pictureChanged = latest.settingsRevision !== oldSettingsRevision || oldCount !== latest.slides.length ||
			oldPosition !== latest.slides.findIndex((slide) => slide.id === currentId);
		if (newState && (newState.revision !== oldCurrentRevision || pictureChanged) && !newState.conflict) await renderActiveSlide();
		else updateDesignInspector();
	} catch (error) {
		if (!project) showStageError(error instanceof Error ? error.message : 'Unable to connect to the local editor.');
	}
}

function showStageError(message: string) {
	stageEmpty.hidden = false;
	stageEmpty.innerHTML = `<strong>Project unavailable</strong><p></p>`;
	stageEmpty.querySelector('p')!.textContent = message;
	$('#project-title').textContent = 'Project connection unavailable';
	updateSaveStatus(undefined);
}

async function selectSlide(id: string) {
	if (id === targetSlideId() || !slideStates.has(id)) return;
	if (textEdit) {
		finishTextEditThen(() => void selectSlide(id));
		return;
	}
	await renderSlide(id);
}

function navigateSlides(direction: -1 | 1, keepListFocus = false) {
	if (!project) return;
	// Count from the slide that is still loading, so quick key presses are not lost.
	const from = targetSlideId();
	const index = project.slides.findIndex((slide) => slide.id === from);
	const nextSlide = project.slides[index + direction];
	if (!nextSlide) return;
	void selectSlide(nextSlide.id).then(() => {
		if (keepListFocus && currentId === nextSlide.id) {
			slideList.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		}
	});
}

/**
 * The slide whose render is still on its way: only the latest request counts,
 * and code that sets currentId directly replaces a switch that was loading.
 */
const pendingSlideId = () => pendingRender?.request === lastRenderRequest && pendingRender.fromId === currentId
	? pendingRender.slideId
	: undefined;
/** The slide that the stage shows next: the one still loading, or the current one. */
const targetSlideId = () => pendingSlideId() ?? currentId;
/** False while the stage still shows the previous render, which must not be edited. */
const canvasReady = () => !slideFrame.hidden && pendingSlideId() === undefined;

/** Keep the previous slide on stage while the next one loads, and only dim it if loading is slow. */
function beginRenderPending() {
	if (slideFrame.hidden) {
		stageEmpty.hidden = false;
		stageEmpty.innerHTML = '<span class="loading-spinner"></span><p>Preparing your canvas</p>';
		return;
	}
	slideFrame.inert = true;
	if (renderSpinnerTimer) return;
	renderSpinnerTimer = window.setTimeout(() => {
		renderSpinnerTimer = 0;
		if (pendingSlideId() !== undefined && !slideFrame.hidden) slideLoading.hidden = false;
	}, renderSpinnerDelay);
}

function endRenderPending() {
	window.clearTimeout(renderSpinnerTimer);
	renderSpinnerTimer = 0;
	pendingRender = undefined;
	slideLoading.hidden = true;
	slideFrame.inert = false;
}

/** Refresh the stage. A switch that is still loading wins over the slide it is leaving. */
function renderActiveSlide() {
	return renderSlide(targetSlideId());
}

/**
 * Render a slide and put it on stage. When it is not the current slide, the
 * switch happens only once its canvas is ready, so the stage never goes blank.
 */
async function renderSlide(slideId: string) {
	const slide = slideStates.get(slideId)?.slide;
	if (!slide || !project) return;
	const requestNumber = ++lastRenderRequest;
	pendingRender = { request: requestNumber, slideId, fromId: currentId };
	beginRenderPending();
	let shown = false;
	try {
		const response = await fetch(`${api('api/render')}?id=${encodeURIComponent(slide.id)}`, { cache: 'no-store' });
		const html = await response.text();
		if (!response.ok) throw new Error(html || `Renderer returned ${response.status}.`);
		if (requestNumber !== lastRenderRequest) return;
		if (!showRenderedSlide(slideId)) return;
		shown = true;
		const wrapper = document.createElement('div');
		wrapper.innerHTML = html;
		const parsed = new DOMParser().parseFromString(html, 'text/html');
		const canvas = parsed.querySelector('.slide-canvas') || wrapper.querySelector('.slide-canvas');
		if (!canvas) throw new Error('The renderer response did not include a .slide-canvas.');
		parsed.head.querySelectorAll('style, link[rel="stylesheet"]').forEach(ensureRenderStyle);
		wrapper.querySelectorAll('style, link[rel="stylesheet"]').forEach(ensureRenderStyle);
		// A new canvas replaces the image being cropped; its crop is not applied.
		endCropEdit(false);
		viewport.replaceChildren(canvas.cloneNode(true));
		const liveCanvas = viewport.querySelector<HTMLElement>('.slide-canvas')!;
		liveCanvas.style.width = `${project.width}px`;
		liveCanvas.style.height = `${project.height}px`;
		liveCanvas.style.position = 'relative';
		liveCanvas.dataset.editorCanvas = 'true';
		liveCanvas.querySelectorAll(canvasObjectSelector).forEach((object) => {
			(object as HTMLElement).classList.add('editor-object');
		});
		for (const text of liveCanvas.querySelectorAll<HTMLElement>(textObjectSelector)) {
			text.tabIndex = 0;
			text.setAttribute('aria-describedby', 'text-edit-hint');
		}
		viewport.style.width = `${project.width}px`;
		viewport.style.height = `${project.height}px`;
		captureBaseStyles(liveCanvas, slide.layout);
		applyLayoutToCanvas();
		attachCanvasInteractions(liveCanvas);
		stageEmpty.hidden = true;
		slideFrame.hidden = false;
		fitCanvas();
		renderObjectList(liveCanvas);
		updateSelectionInspector();
	} catch (error) {
		if (requestNumber !== lastRenderRequest) return;
		// A slide that fails to render still becomes current, so its error is shown.
		if (!shown && !showRenderedSlide(slideId)) return;
		slideFrame.hidden = true;
		showStageError(error instanceof Error ? error.message : 'The slide could not be rendered.');
		renderObjectList();
		updateSelectionInspector();
	}
}

/** Finish a render: make its slide current. False when the slide was removed while it loaded. */
function showRenderedSlide(slideId: string) {
	endRenderPending();
	if (!slideStates.has(slideId)) return false;
	if (slideId !== currentId) {
		currentId = slideId;
		selectedObjectId = '';
		updateSlideChrome();
	}
	clearObjectList();
	return true;
}

function ensureRenderStyle(node: Element) {
	const key = node.tagName === 'LINK' ? (node as HTMLLinkElement).href : node.textContent || '';
	const match = [...document.head.querySelectorAll('[data-render-style]')].some((existing) => existing.getAttribute('data-render-style') === key);
	if (match) return;
	const copy = node.cloneNode(true) as HTMLElement;
	copy.setAttribute('data-render-style', key);
	document.head.append(copy);
}

function fitCanvas() {
	if (!project) return;
	const rect = stageArea.getBoundingClientRect();
	// Leave room on both sides for the floating insert toolbar.
	fitScale = Math.min((rect.width - 136) / project.width, (rect.height - 112) / project.height);
	fitScale = Math.min(1, Math.max(0.08, fitScale));
	renderCamera();
}

function stagePoint(clientX: number, clientY: number) {
	const rect = stageArea.getBoundingClientRect();
	return { x: clientX - rect.left, y: clientY - rect.top };
}

function stageCenter() {
	return { x: stageArea.clientWidth / 2, y: stageArea.clientHeight / 2 };
}

function activeScale() {
	return zoom || fitScale;
}

function positionFrame() {
	if (!project) return;
	const scale = activeScale();
	const width = project.width * scale;
	const height = project.height * scale;
	slideFrame.style.left = `${(stageArea.clientWidth - width) / 2 + panX}px`;
	slideFrame.style.top = `${(stageArea.clientHeight - height) / 2 + panY}px`;
}

function renderCamera() {
	if (!project) return;
	const scale = activeScale();
	const width = project.width * scale;
	const height = project.height * scale;
	slideFrame.style.width = `${width}px`;
	slideFrame.style.height = `${height}px`;
	viewport.style.transform = `scale(${scale})`;
	positionFrame();
	$('#zoom-level').textContent = `${Math.round(scale * 100)}%`;
	updateSelectionOverlay();
}

function setZoom(next: number, anchor = stageCenter()) {
	if (!project || !Number.isFinite(next)) return;
	const previousScale = activeScale();
	const nextScale = Math.min(2, Math.max(0.08, next));
	const previousWidth = project.width * previousScale;
	const previousHeight = project.height * previousScale;
	const left = (stageArea.clientWidth - previousWidth) / 2 + panX;
	const top = (stageArea.clientHeight - previousHeight) / 2 + panY;
	const logicalX = (anchor.x - left) / previousScale;
	const logicalY = (anchor.y - top) / previousScale;
	zoom = nextScale;
	const nextWidth = project.width * nextScale;
	const nextHeight = project.height * nextScale;
	panX = anchor.x - logicalX * nextScale - (stageArea.clientWidth - nextWidth) / 2;
	panY = anchor.y - logicalY * nextScale - (stageArea.clientHeight - nextHeight) / 2;
	renderCamera();
}

function panCamera(dx: number, dy: number) {
	if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
	panX += dx;
	panY += dy;
	positionFrame();
}

function handleStageWheel(event: WheelEvent) {
	if (event.metaKey || event.ctrlKey) {
		if (slideFrame.hidden || !project || !viewport.querySelector('.slide-canvas')) return;
		event.preventDefault();
		if (webkitGestureStartScale !== undefined || drag?.started || stageArea.classList.contains('is-panning')) {
			// WebKit can emit both gesture events and wheel events for one pinch.
			return;
		}
		const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
			: event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? slideFrame.clientHeight : 1;
		const delta = Number(event.deltaY) * unit;
		if (!Number.isFinite(delta) || delta === 0) return;
		const pinchGain = event.ctrlKey && !event.metaKey && !physicalControlDown ? TRACKPAD_PINCH_GAIN : 1;
		const next = activeScale() * Math.exp(-delta * 0.0015 * pinchGain);
		if (Number.isFinite(next)) setZoom(next, stagePoint(event.clientX, event.clientY));
		return;
	}
	if (event.shiftKey || event.altKey || slideFrame.hidden || !project || !viewport.querySelector('.slide-canvas') || textEdit) return;
	const target = eventTargetElement(event);
	if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return;
	if (webkitGestureStartScale !== undefined || drag?.started || stageArea.classList.contains('is-panning')) return;
	const xUnit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
		: event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? stageArea.clientWidth : 1;
	const yUnit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
		: event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? stageArea.clientHeight : 1;
	const dx = Number(event.deltaX) * xUnit;
	const dy = Number(event.deltaY) * yUnit;
	if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return;
	event.preventDefault();
	panCamera(-dx, -dy);
}

function zoomFromWebKitGesture(event: Event) {
	const gesture = event as Event & { scale?: number };
	if (event.type === 'gestureend') {
		if (webkitGestureStartScale !== undefined) event.preventDefault();
		webkitGestureStartScale = undefined;
		return;
	}
	if (slideFrame.hidden || !project || !viewport.querySelector('.slide-canvas') || drag?.started || stageArea.classList.contains('is-panning')) return;
	event.preventDefault();
	if (event.type === 'gesturestart') {
		webkitGestureStartScale = activeScale();
		return;
	}
	const gestureScale = Number(gesture.scale);
	if (webkitGestureStartScale !== undefined && Number.isFinite(gestureScale) && gestureScale > 0) {
		const next = webkitGestureStartScale * gestureScale ** TRACKPAD_PINCH_GAIN;
		const point = event as Event & { clientX?: number; clientY?: number };
		const anchor = Number.isFinite(point.clientX) && Number.isFinite(point.clientY)
			? stagePoint(point.clientX!, point.clientY!) : stageCenter();
		if (Number.isFinite(next)) setZoom(next, anchor);
	}
}

function setFitZoom() {
	zoom = 0;
	panX = 0;
	panY = 0;
	fitCanvas();
}

function selectedElement() {
	const canvas = viewport.querySelector<HTMLElement>('.slide-canvas');
	if (!canvas || !selectedObjectId) return null;
	return [...canvas.querySelectorAll<HTMLElement>(canvasObjectSelector)].find((element) => canvasObjectId(element) === selectedObjectId) || null;
}

function clearObjectList() {
	if (!objectList) return;
	const active = document.activeElement;
	if (active instanceof HTMLElement && objectList.contains(active)) {
		objectListFocusId = active.dataset.listObjectId;
	}
	objectButtons.clear();
	pressedObjectButton = undefined;
	objectList.setAttribute('aria-busy', 'true');
	objectList.replaceChildren();
	if (objectListEmpty) objectListEmpty.hidden = true;
}

function renderObjectList(canvas?: HTMLElement) {
	if (!objectList) return;
	for (const object of canvas?.querySelectorAll<HTMLElement>(canvasObjectSelector) ?? []) {
		const id = canvasObjectId(object);
		if (!id || objectButtons.has(id)) continue;
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'object-list-item';
		button.dataset.listObjectId = id;
		button.setAttribute('aria-pressed', 'false');
		const alt = isImageElement(object) ? innerImage(object)?.getAttribute('alt') : object.getAttribute('alt');
		const name = alt || (object.matches('table') ? 'Table' : readableObjectName(object));
		const label = document.createElement('span');
		label.className = 'object-list-name';
		label.textContent = name;
		button.append(label);
		button.title = name;
		objectButtons.set(id, button);
	}
	syncObjectListFlags();
	objectList.replaceChildren(...objectButtons.values());
	objectList.setAttribute('aria-busy', 'false');
	if (objectListEmpty) objectListEmpty.hidden = objectButtons.size > 0;
	if (objectListFocusId && !textEdit && document.activeElement === document.body) {
		const focusTarget = objectButtons.get(objectListFocusId) ?? objectButtons.values().next().value;
		focusTarget?.focus({ preventScroll: true });
	}
	objectListFocusId = undefined;
}

/** Show a lock icon on list items of locked objects. */
function syncObjectListFlags() {
	const movables = new Map<string, string | undefined>();
	for (const element of viewport.querySelectorAll<HTMLElement>(`.slide-canvas :is(${canvasObjectSelector})`)) {
		const id = canvasObjectId(element);
		if (id) movables.set(id, element.closest<HTMLElement>('[data-object-id]')?.dataset.objectId);
	}
	for (const [id, button] of objectButtons) {
		const locked = isLocked(movables.get(id));
		let icon = button.querySelector<HTMLElement>('.object-list-lock');
		if (locked && !icon) {
			icon = document.createElement('span');
			icon.className = 'object-list-lock';
			icon.setAttribute('role', 'img');
			icon.setAttribute('aria-label', 'Locked');
			icon.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></svg>';
			button.append(icon);
		} else if (!locked) icon?.remove();
		button.classList.toggle('is-locked', locked);
	}
}

function syncObjectListSelection() {
	const button = objectButtons.get(selectedObjectId);
	if (button === pressedObjectButton) return;
	pressedObjectButton?.setAttribute('aria-pressed', 'false');
	button?.setAttribute('aria-pressed', 'true');
	pressedObjectButton = button;
}

function measureElement(element: HTMLElement): Box {
	const canvas = viewport.querySelector<HTMLElement>('.slide-canvas');
	const canvasRect = canvas?.getBoundingClientRect();
	const rect = element.getBoundingClientRect();
	const scale = canvasRect && project ? canvasRect.width / project.width || 1 : 1;
	return {
		x: canvasRect ? (rect.left - canvasRect.left) / scale : element.offsetLeft,
		y: canvasRect ? (rect.top - canvasRect.top) / scale : element.offsetTop,
		width: rect.width / scale || element.offsetWidth,
		height: rect.height / scale || element.offsetHeight,
	};
}

/** A line's box in canvas coordinates: from the layout, or measured when the layout has no geometry yet. */
function lineBox(element: HTMLElement, objectId: string): LineBox {
	const spec = currentLayout()?.objects[objectId];
	const width = spec?.size?.width ?? element.offsetWidth;
	const height = spec?.size?.height ?? element.offsetHeight;
	const rotation = spec?.rotation ?? 0;
	if (spec?.position) return { x: spec.position.x, y: spec.position.y, width, height, rotation };
	// A rotated element's bounding box has the same center as the element.
	const measured = measureElement(element);
	return { x: measured.x + (measured.width - width) / 2, y: measured.y + (measured.height - height) / 2, width, height, rotation };
}

function objectLayout(objectId = selectedObjectId): LayoutObject {
	const layout = currentLayout();
	if (!layout) return {};
	return layout.objects[objectId] || (layout.objects[objectId] = {});
}

function cssName(property: string) {
	return property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/**
 * Remember each object's inline style without the layout values the renderer
 * merged into it, so the editor can also remove a layout property later.
 */
function captureBaseStyles(canvas: HTMLElement, layout: Layout) {
	const probe = document.createElement('div');
	for (const element of canvas.querySelectorAll<HTMLElement>('[data-object-id]')) {
		const spec = layout.objects[element.dataset.objectId ?? ''];
		probe.style.cssText = element.style.cssText;
		if (spec?.position) ['position', 'left', 'top'].forEach((name) => probe.style.removeProperty(name));
		if (spec?.size) ['width', 'height'].forEach((name) => probe.style.removeProperty(name));
		if (spec?.rotation !== undefined) probe.style.removeProperty('transform');
		if (spec?.zIndex !== undefined) probe.style.removeProperty('z-index');
		if (verticalAlignContent(spec?.verticalAlign)) probe.style.removeProperty('align-content');
		for (const property of Object.keys(spec?.style ?? {})) probe.style.removeProperty(cssName(property));
		if (isCropFrame(element)) {
			// The frame's own styles come back from the layout when it is cropped.
			for (const property of [...CROP_PROPERTIES, 'overflow']) probe.style.removeProperty(property);
			if (probe.style.display === CROP_FRAME_STYLE.display) probe.style.removeProperty('display');
		}
		element.dataset.baseStyle = probe.style.cssText;
	}
}

/** True for the frame element that the Image component renders around a cropped image. */
function isCropFrame(element: HTMLElement) {
	return element.dataset.mekuristComponent === 'Image' && !(element instanceof HTMLImageElement);
}

/**
 * Wrap an Image in its crop frame or unwrap it, so the canvas has the markup
 * the renderer produces for the layout (see packages/sdk/crop.ts). Returns the
 * element that now carries the object ID.
 */
function syncCropFrame(element: HTMLElement, crop: ImageCrop | undefined): HTMLElement {
	if (element.dataset.mekuristComponent !== 'Image' || Boolean(crop) === isCropFrame(element)) return element;
	const focused = document.activeElement === element;
	let next: HTMLElement;
	if (crop) {
		const image = element as HTMLImageElement;
		const frame = document.createElement('span');
		for (const { name, value } of [...image.attributes]) {
			if (name === 'style' || IMAGE_ONLY_ATTRIBUTES.includes(name)) continue;
			frame.setAttribute(name, value);
			image.removeAttribute(name);
		}
		image.removeAttribute('style');
		Object.assign(image.style, CROPPED_IMAGE_STYLE);
		image.replaceWith(frame);
		frame.append(image);
		next = frame;
	} else {
		const image = element.querySelector('img');
		if (!image) return element;
		image.removeAttribute('style');
		for (const { name, value } of [...element.attributes]) if (name !== 'style') image.setAttribute(name, value);
		element.replaceWith(image);
		next = image;
	}
	if (focused) next.focus({ preventScroll: true });
	return next;
}

function applyLayoutToCanvas() {
	const canvas = viewport.querySelector<HTMLElement>('.slide-canvas');
	const layout = currentLayout();
	if (!canvas || !layout) return;
	for (const rendered of canvas.querySelectorAll<HTMLElement>('[data-object-id]')) {
		const id = rendered.dataset.objectId;
		if (!id) continue;
		const spec = layout.objects[id];
		const crop = effectiveCrop(spec);
		const element = syncCropFrame(rendered, crop);
		if (element.dataset.baseStyle !== undefined) element.style.cssText = element.dataset.baseStyle;
		element.toggleAttribute('data-editor-locked', Boolean(spec?.locked));
		if (!spec) continue;
		if (spec.position) {
			element.style.position = element.dataset.markdownPlacement ? 'relative' : 'absolute';
			element.style.left = `${spec.position.x}px`;
			element.style.top = `${spec.position.y}px`;
		}
		if (spec.size) {
			element.style.width = `${spec.size.width}px`;
			element.style.height = `${spec.size.height}px`;
		}
		if (spec.rotation !== undefined) element.style.rotate = `${spec.rotation}deg`;
		if (spec.zIndex !== undefined) element.style.zIndex = String(spec.zIndex);
		if (spec.style) {
			for (const [property, value] of Object.entries(spec.style)) {
				const cssName = property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
				const unitless = /^(opacity|z-index|font-weight|line-height|flex|order|zoom)$/i.test(cssName);
				const cssValue = typeof value === 'number' && !unitless ? `${value}px` : String(value);
				element.style.setProperty(cssName, cssValue);
			}
		}
		// After the styles, as in the renderer: the field wins over an `alignContent` style.
		const alignContent = verticalAlignContent(spec.verticalAlign);
		if (alignContent) element.style.alignContent = alignContent;
		if (crop) {
			// The same order as the Image component: layout styles may change the
			// frame's display, but it always clips the image.
			if (!spec.style?.display && !element.style.display) element.style.display = CROP_FRAME_STYLE.display;
			for (const [property, value] of Object.entries({ ...CROP_FRAME_CLIP_STYLE, ...cropVariables(crop) })) {
				element.style.setProperty(property, value);
			}
		}
	}
	updateSelectionOverlay();
}

function attachCanvasInteractions(canvas: HTMLElement) {
	canvas.addEventListener('pointerdown', onCanvasPointerDown);
	canvas.addEventListener('focusin', (event) => {
		const target = eventTargetElement(event);
		const text = target?.closest<HTMLElement>(textObjectSelector);
		const id = canvasObjectId(text);
		if (textEdit || !id || selectedObjectId === id || lockedTarget(target)) return;
		// Focusing a group member from outside the selection, as a right-click
		// does, selects the whole group like a click.
		const movable = text?.closest<HTMLElement>('[data-object-id]')?.dataset.objectId;
		const group = movable ? objectGroup(movable) : undefined;
		if (movable && group && group !== enteredGroup && !selectionIds().includes(movable)) {
			selectObjects(withGroups([movable]));
			return;
		}
		selectedObjectId = id;
		updateSelectionInspector();
	});
	canvas.addEventListener('dblclick', (event) => {
		const target = eventTargetElement(event);
		if (cropEdit) {
			// Double-clicking the image again applies the crop.
			if (target && cropEdit.overlay.contains(target)) endCropEdit(true);
			return;
		}
		if (textEdit || lockedTarget(target)) return;
		const object = target?.closest<HTMLElement>(canvasObjectSelector);
		const id = canvasObjectId(object);
		const movable = object?.closest<HTMLElement>('[data-object-id]')?.dataset.objectId;
		const group = movable ? objectGroup(movable) : undefined;
		if (id && group && group !== enteredGroup) {
			// The first double-click enters the group and selects the member; a
			// second one edits its text.
			event.preventDefault();
			enteredGroup = group;
			selectCanvasObject(id);
			return;
		}
		if (object?.matches(croppableSelector) && id === selectedObjectId) {
			event.preventDefault();
			void beginCropEdit();
			return;
		}
		if (!object?.matches(textObjectSelector)) return;
		event.preventDefault();
		void openTextEditor(object);
	});
	canvas.addEventListener('keydown', (event) => {
		const object = eventTargetElement(event);
		if (cropEdit || event.key !== 'Enter' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
			!(object instanceof HTMLElement)) return;
		if (object.matches(croppableSelector) && canvasObjectId(object) === selectedObjectId) {
			// Enter on a selected image starts cropping; the same key must not apply it.
			event.preventDefault();
			event.stopPropagation();
			void beginCropEdit();
			return;
		}
		if (!object.matches(textObjectSelector)) return;
		// A locked object's text can be edited once it is selected from the object list.
		if (lockedTarget(object) && canvasObjectId(object) !== selectedObjectId) return;
		event.preventDefault();
		void openTextEditor(object);
	});
	canvas.addEventListener('click', (event) => {
		if (event.detail !== 0 || textEdit || !eventTargetElement(event)?.closest('[data-editor-move-table]')) return;
		const tableId = selectedMarkdownTable()?.dataset.objectId;
		if (tableId) selectCanvasObject(tableId);
	});
	canvas.addEventListener('pointermove', (event) => {
		const target = eventTargetElement(event);
		if (target?.closest(canvasObjectSelector) && !lockedTarget(target)) canvas.classList.add('is-object-hovered');
		else canvas.classList.remove('is-object-hovered');
	});
}

function eventTargetElement(event: Event | null): Element | null {
	return event?.target instanceof Element ? event.target : null;
}

function canvasElementById(id: string) {
	return [...viewport.querySelectorAll<HTMLElement>(`.slide-canvas :is(${canvasObjectSelector})`)].find((element) => canvasObjectId(element) === id) ?? null;
}

function movableById(id: string) {
	const canvas = viewport.querySelector<HTMLElement>('.slide-canvas');
	return canvas ? [...canvas.querySelectorAll<HTMLElement>('[data-object-id]')].find((element) => element.dataset.objectId === id) ?? null : null;
}

function isLocked(id: string | undefined): boolean {
	return Boolean(id && currentLayout()?.objects[id]?.locked);
}

/** True when the target belongs to a locked object. Clicks and drags on the canvas pass through it. */
function lockedTarget(target: Element | null | undefined): boolean {
	return isLocked(target?.closest<HTMLElement>('[data-object-id]')?.dataset.objectId);
}

/** Members of a group that are on the canvas, sorted by ID. */
function groupMembers(group: string): string[] {
	const layout = currentLayout();
	return layout ? groupMemberIds(layout.objects, group).filter((id) => movableById(id)) : [];
}

/** The object's group, if at least two of its members are on the canvas. */
function objectGroup(id: string): string | undefined {
	const group = currentLayout()?.objects[id]?.group;
	return group && groupMembers(group).length > 1 ? group : undefined;
}

/** The IDs with the other members of their groups, except members of the entered group. */
function withGroups(ids: string[]): string[] {
	const result: string[] = [];
	for (const id of ids) {
		const group = objectGroup(id);
		for (const member of group && group !== enteredGroup ? [id, ...groupMembers(group)] : [id]) {
			if (!result.includes(member)) result.push(member);
		}
	}
	return result;
}

/** IDs of every selected movable object, primary selection first. */
function selectionIds(): string[] {
	const primary = selectedMovableId();
	if (!primary) return [];
	const ids = [primary];
	for (const id of extraSelection) if (!ids.includes(id) && movableById(id)) ids.push(id);
	return ids;
}

/** Add an object to the selection or remove it, as Shift-click does. */
function toggleSelection(id: string) {
	const element = movableById(id);
	if (!element) return;
	// A group is added or removed as a whole.
	const unit = withGroups([id]);
	const ids = selectionIds();
	if (ids.includes(id)) {
		const remaining = ids.filter((candidate) => !unit.includes(candidate));
		extraSelection = remaining.slice(1);
		selectCanvasObject(remaining[0] ?? '', true);
	} else if (!ids.length) {
		selectObjects(unit);
	} else {
		extraSelection = [...ids, ...unit.filter((member) => member !== id)];
		selectCanvasObject(id, true);
	}
}

function selectObjects(ids: string[]) {
	extraSelection = ids.slice(1);
	selectCanvasObject(ids[0] ?? '', true);
}

function selectCanvasObject(id: string, keepGroup = false) {
	if (!keepGroup) extraSelection = [];
	extraSelection = extraSelection.filter((candidate) => candidate !== id);
	selectedObjectId = id;
	// Selecting anything outside the entered group leaves it.
	const primary = selectedMovableId();
	if (enteredGroup && (!primary || currentLayout()?.objects[primary]?.group !== enteredGroup)) enteredGroup = undefined;
	const object = selectedElement();
	if (object) {
		if (!object.hasAttribute('tabindex')) object.tabIndex = -1;
		object.focus({ preventScroll: true });
	} else if (document.activeElement instanceof HTMLElement && viewport.contains(document.activeElement)) {
		document.activeElement.blur();
	}
	updateSelectionInspector();
}

function bringSelectedObjectIntoView() {
	const object = selectedElement();
	if (!object) return;
	const stage = stageArea.getBoundingClientRect();
	const box = object.getBoundingClientRect();
	let dx = 0;
	let dy = 0;
	if (box.right <= stage.left || box.left >= stage.right) dx = (stage.left + stage.right - box.left - box.right) / 2;
	if (box.bottom <= stage.top || box.top >= stage.bottom) dy = (stage.top + stage.bottom - box.top - box.bottom) / 2;
	if (dx || dy) panCamera(dx, dy);
}

function selectedMarkdownTable() {
	return selectedElement()?.closest<HTMLElement>('table[data-markdown-placement]');
}

function onCanvasPointerDown(event: PointerEvent) {
	if (textEdit || !event.isPrimary || event.button !== 0) return;
	const target = event.target instanceof Element ? event.target : null;
	if (!target) return;
	if (target.closest('[data-editor-move-table]')) {
		const id = selectedMarkdownTable()?.dataset.objectId;
		if (!id) return;
		selectCanvasObject(id);
		beginPointerAction(event, 'move', id);
		return;
	}
	if (target.closest('[data-editor-resize-handle]')) {
		if (!selectedObjectId || isLocked(selectedMovableId())) return;
		beginPointerAction(event, 'resize', selectedObjectId);
		return;
	}
	const lineHandle = target.closest<HTMLElement>('[data-editor-line-handle]');
	if (lineHandle) {
		if (!selectedObjectId || isLocked(selectedMovableId())) return;
		beginPointerAction(event, 'endpoint', selectedObjectId, lineHandle.dataset.editorLineHandle as LineEnd);
		return;
	}
	// Locked objects ignore clicks; the stage starts a marquee instead.
	if (lockedTarget(target)) return;
	const object = target.closest<HTMLElement>(canvasObjectSelector);
	const id = canvasObjectId(object);
	if (!id) return;
	const movable = object?.closest<HTMLElement>('[data-object-id]')?.dataset.objectId;
	if ((event.shiftKey || event.metaKey || event.ctrlKey) && movable) {
		event.preventDefault();
		toggleSelection(movable);
		if (selectionIds().includes(movable)) beginPointerAction(event, 'move', movable);
		return;
	}
	const group = movable ? objectGroup(movable) : undefined;
	if (event.altKey && group) {
		// ⌥-click selects one member of a group, like a double-click.
		enteredGroup = group;
		selectCanvasObject(id);
		if (object?.dataset.objectId) beginPointerAction(event, 'move', id);
		else event.preventDefault();
		return;
	}
	if (movable && selectionIds().length > 1 && selectionIds().includes(movable)) {
		// Dragging one object of a multiple selection moves them all.
		extraSelection = selectionIds();
		selectCanvasObject(movable, true);
		beginPointerAction(event, 'move', movable);
		return;
	}
	if (movable && group && group !== enteredGroup) {
		// Clicking a member selects the whole group.
		selectObjects(withGroups([movable]));
		beginPointerAction(event, 'move', movable);
		return;
	}
	selectCanvasObject(id);
	if (object?.dataset.objectId) beginPointerAction(event, 'move', id);
	else event.preventDefault();
}

function beginPointerAction(event: PointerEvent, mode: DragState['mode'], objectId: string, lineEnd?: LineEnd) {
	const state = currentState();
	const element = selectedElement();
	const canvas = element?.closest<HTMLElement>('.slide-canvas');
	if (!state || !element || !canvas || isLocked(objectId)) return;
	if (mode === 'endpoint' && (!lineEnd || !isLineElement(element))) return;
	event.preventDefault();
	window.clearTimeout(state.saveTimer);
	const canvasBox = measureElement(element);
	const position = currentLayout()?.objects[objectId]?.position;
	const box = { ...canvasBox, ...(position ?? (element.dataset.markdownPlacement ? { x: 0, y: 0 } : {})) };
	const groupElements = mode === 'move' ? selectionIds().filter((id) => id !== objectId && !isLocked(id)).map(movableById)
		.filter((peer): peer is HTMLElement => Boolean(peer)) : [];
	const moving = [element, ...groupElements];
	const targets = mode === 'move' ? [...canvas.querySelectorAll<HTMLElement>('[data-object-id]')]
		.filter((peer) => moving.every((item) => !peer.contains(item) && !item.contains(peer)) && peer.getClientRects().length > 0)
		.map(measureElement) : [];
	const group = groupElements.map((peer) => {
		const peerBox = measureElement(peer);
		const id = peer.dataset.objectId!;
		const peerPosition = currentLayout()?.objects[id]?.position ?? (peer.dataset.markdownPlacement ? { x: 0, y: 0 } : { x: peerBox.x, y: peerBox.y });
		return { id, box: peerBox, position: { ...peerPosition } };
	});
	drag = {
		slide: state,
		mode,
		pointerId: event.pointerId,
		objectId,
		startX: event.clientX,
		startY: event.clientY,
		box,
		canvasBox,
		targets,
		canvas,
		started: false,
		group,
		keepAspect: element.matches(`${imageSelector}, video`),
	};
	if (mode === 'endpoint' && lineEnd) {
		const box = lineBox(element, objectId);
		drag.line = { end: lineEnd, box, point: lineEndpoints(box)[lineEnd] };
	}
	window.addEventListener('pointermove', onPointerMove);
	window.addEventListener('pointerup', onPointerUp);
	window.addEventListener('pointercancel', onPointerUp);
}

function onPointerMove(event: PointerEvent) {
	if (!drag || event.pointerId !== drag.pointerId || !project || !currentState()) return;
	if (!drag.canvas.isConnected || drag.canvas.dataset.slideId !== currentId) {
		onPointerUp(event);
		return;
	}
	const pointerX = event.clientX - drag.startX;
	const pointerY = event.clientY - drag.startY;
	if (!drag.started) {
		if (Math.hypot(pointerX, pointerY) < 3) return;
		drag.started = true;
		document.body.classList.add('is-dragging-canvas');
	}
	const scale = drag.canvas.getBoundingClientRect().width / project.width || 1;
	const dx = pointerX / scale;
	const dy = pointerY / scale;
	const spec = objectLayout(drag.objectId);
	if (drag.mode === 'move') {
		// Snap the bounding box of everything that moves.
		const boxes = [drag.canvasBox, ...drag.group.map((member) => member.box)];
		const left = Math.min(...boxes.map((box) => box.x));
		const top = Math.min(...boxes.map((box) => box.y));
		const bounds = {
			x: left + dx,
			y: top + dy,
			width: Math.max(...boxes.map((box) => box.x + box.width)) - left,
			height: Math.max(...boxes.map((box) => box.y + box.height)) - top,
		};
		const snapped = snapBox(bounds, drag.targets, project, 6 / scale);
		const moveX = snapped.x - left;
		const moveY = snapped.y - top;
		spec.position = { x: Math.round(drag.box.x + moveX), y: Math.round(drag.box.y + moveY) };
		for (const member of drag.group) {
			objectLayout(member.id).position = { x: Math.round(member.position.x + moveX), y: Math.round(member.position.y + moveY) };
		}
		showSnapGuides(drag.canvas, snapped, scale);
	} else if (drag.mode === 'endpoint' && drag.line) {
		const point = { x: drag.line.point.x + dx, y: drag.line.point.y + dy };
		const next = moveLineEndpoint(drag.line.box, drag.line.end, point, { snap: event.shiftKey });
		spec.position = { x: next.x, y: next.y };
		spec.size = { width: next.width, height: next.height };
		spec.rotation = next.rotation;
	} else {
		let width = Math.max(24, Math.round(drag.box.width + dx));
		let height = Math.max(24, Math.round(drag.box.height + dy));
		if (drag.keepAspect !== event.shiftKey && drag.box.width > 0 && drag.box.height > 0) {
			const ratio = drag.box.width / drag.box.height;
			if (Math.abs(dx) >= Math.abs(dy) * ratio) height = Math.max(1, Math.round(width / ratio));
			else width = Math.max(1, Math.round(height * ratio));
		}
		spec.size = { width, height };
	}
	markLayoutChanged();
}

function onPointerUp(event: PointerEvent) {
	if (!drag || event.pointerId !== drag.pointerId) return;
	const { slide, mode, started } = drag;
	if (started) window.setTimeout(() => commitLayoutHistory(slide, mode === 'resize' ? 'Resize' : mode === 'endpoint' ? 'Move endpoint' : 'Move'));
	drag.canvas.querySelectorAll('.editor-snap-guide').forEach((guide) => guide.remove());
	drag = null;
	document.body.classList.remove('is-dragging-canvas');
	window.removeEventListener('pointermove', onPointerMove);
	window.removeEventListener('pointerup', onPointerUp);
	window.removeEventListener('pointercancel', onPointerUp);
	scheduleLayoutSave(slide);
}

function showSnapGuides(canvas: HTMLElement, result: SnapResult, scale: number) {
	for (const [axis, coordinate] of [['x', result.guideX], ['y', result.guideY]] as const) {
		let guide = canvas.querySelector<HTMLElement>(`.editor-snap-guide[data-axis="${axis}"]`);
		if (coordinate === undefined) {
			guide?.remove();
			continue;
		}
		if (!guide) {
			guide = document.createElement('div');
			guide.className = 'editor-snap-guide';
			guide.dataset.axis = axis;
			guide.setAttribute('aria-hidden', 'true');
			canvas.append(guide);
		}
		guide.style.setProperty('--guide-position', `${coordinate}px`);
		guide.style.setProperty('--guide-width', `${1 / scale}px`);
	}
}

function markLayoutChanged() {
	const state = currentState();
	if (!state) return;
	state.dirty = true;
	state.lastError = undefined;
	state.epoch += 1;
	applyLayoutToCanvas();
	updateSelectionInspector();
	updateSaveStatus(state);
	scheduleLayoutSave(state);
	scheduleLayoutHistory(state);
}

function scheduleLayoutSave(state: SlideState) {
	window.clearTimeout(state.saveTimer);
	if (!state.dirty || state.conflict || state.lastError || state.saving ||
		drag?.slide === state || textEdit?.slideId === state.slide.id) return;
	state.saveTimer = window.setTimeout(() => {
		if (slideStates.get(state.slide.id) !== state) return;
		if (slideMutation || textEdit || [...slideStates.values()].some((slide) => slide.saving)) {
			scheduleLayoutSave(state);
			return;
		}
		void saveLayout(state);
	}, 450);
}

async function saveLayout(state = currentState()) {
	if (!state || !state.dirty || state.conflict) return;
	window.clearTimeout(state.saveTimer);
	if (state.saving) {
		state.queued = true;
		await state.savePromise;
		if (state.dirty && !state.conflict) await saveLayout(state);
		return;
	}
	state.saving = true;
	state.queued = false;
	const payloadLayout = clone(state.draft);
	const epoch = state.epoch;
	const revision = state.revision;
	updateSaveStatus();
	const operation = (async () => {
	try {
		const response = await fetch(api('api/layout'), {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ id: state.slide.id, revision, layout: payloadLayout }),
		});
		const body = await response.json();
		if (response.status === 409) {
			state.conflict = true;
			state.lastError = body.error || 'The slide changed elsewhere.';
			try {
				const latest = await fetchProject();
				const remote = latest.slides.find((slide) => slide.id === state.slide.id);
				if (remote) state.remoteSlide = remote;
				project = normalizeProject(latest);
			} catch { /* Keep the local draft available if the server is offline. */ }
			return;
		}
		if (!response.ok || body.error) throw new Error(body.error || 'Could not save layout.');
		const updatedProject = normalizeProject(body as Project);
		const updatedSlide = updatedProject.slides.find((slide) => slide.id === state.slide.id);
		const sourceChanged = updatedSlide && updatedSlide.source !== state.slide.source;
		project = updatedProject;
		if (updatedSlide) {
			state.slide = updatedSlide;
			state.revision = updatedSlide.revision;
			state.baseLayout = clone(payloadLayout);
		}
		state.dirty = state.epoch !== epoch;
		state.lastError = undefined;
		renderSlideList();
		updateSlideChrome();
		if (sourceChanged && currentId === state.slide.id && !drag) await renderActiveSlide();
	} catch (error) {
		state.lastError = error instanceof Error ? error.message : 'Could not save layout.';
	} finally {
		state.saving = false;
		updateSaveStatus();
		if (state.slide.id === currentId) updateConflictBanner();
		if (state.dirty && !state.conflict && state.queued) {
			state.queued = false;
			await saveLayout(state);
		} else scheduleLayoutSave(state);
	}
	})();
	state.savePromise = operation;
	await operation;
}

async function saveSlideTransition(transition: Transition) {
	const state = currentState();
	if (!state) return;
	if (state.conflict || state.lastError) {
		slideTransitionSelect.value = state.slide.transition ?? 'none';
		return;
	}
	const previous = state.slide.transition ?? 'none';
	if (transition === previous) return;
	if (state.dirty || state.saving) await saveLayout(state);
	if (state.conflict || state.lastError) {
		slideTransitionSelect.value = state.slide.transition ?? 'none';
		return;
	}
	state.saving = true;
	state.lastError = undefined;
	slideTransitionSelect.disabled = true;
	updateSaveStatus(state);
	try {
		const revision = state.revision;
		const response = await fetch(api('api/transition'), {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ id: state.slide.id, revision, transition }),
		});
		const body = await response.json();
		if (response.status === 409) {
			const latest = await fetchProject();
			installProject(latest);
			if (currentState()?.revision !== revision) await renderActiveSlide();
			slideTransitionSelect.value = currentSlide()?.transition ?? 'none';
			showToast(body.error || 'The slide changed elsewhere.');
			return;
		}
		if (!response.ok || body.error) throw new Error(body.error || 'Could not save transition.');
		installProject(body as Project);
		updateSelectionInspector();
		showToast('Transition saved');
	} catch (error) {
		slideTransitionSelect.value = currentSlide()?.transition ?? 'none';
		showToast(error instanceof Error ? error.message : 'Could not save transition.');
	} finally {
		state.saving = false;
		updateSaveStatus(state);
		updateSelectionInspector();
	}
}

function updateSelectionInspector() {
	syncObjectListFlags();
	const selected = selectedElement();
	const hasSelection = Boolean(selected && selectedObjectId);
	updateTextEditHint(selected);
	objectProperties.hidden = !hasSelection;
	noSelection.hidden = hasSelection;
	slideProperties.hidden = hasSelection;
	slideTransitionSelect.value = currentSlide()?.transition ?? 'none';
	slideTransitionSelect.disabled = !currentSlide() || Boolean(currentState()?.conflict || currentState()?.saving);
	if (!hasSelection) updateDesignInspector();
	if (!selected || !hasSelection) {
		selectedObjectId = '';
		enteredGroup = undefined;
		viewport.querySelector('.editor-selection-overlay')?.remove();
		syncObjectListSelection();
		updateCommandBars();
		return;
	}
	const state = currentState();
	const spec = state?.draft.objects[selectedObjectId] || {};
	const box = measureElement(selected);
	const ids = selectionIds();
	const multiple = ids.length > 1;
	$('#object-name').textContent = multiple ? `${ids.length} objects` : readableObjectName(selected).slice(0, 28);
	$('#object-id').textContent = multiple ? ids.join(', ') : selectedObjectId;
	$('#position-fields').hidden = multiple;
	$('#align-fields').hidden = !ids.length;
	for (const button of document.querySelectorAll<HTMLButtonElement>('[data-distribute]')) button.disabled = ids.length < 3 || Boolean(textEdit);
	for (const button of document.querySelectorAll<HTMLButtonElement>('[data-align-objects]')) {
		button.disabled = Boolean(textEdit);
		button.title = `${button.getAttribute('aria-label')} ${multiple ? 'to the selection' : 'to the slide'}`;
	}
	const isText = selected.matches(textObjectSelector);
	$('#layout-fields').hidden = !selected.dataset.objectId;
	$('#free-layout-fields').hidden = Boolean(selected.dataset.markdownPlacement);
	$('#position-label').textContent = selected.dataset.markdownPlacement ? 'Offset' : 'Position';
	const isLine = selected.matches(lineSelector);
	const isImage = isImageElement(selected);
	const isList = selected.dataset.textKind === 'list';
	$('#object-kind').textContent = selected.dataset.textKind === 'tableCell' ? 'CELL' : isList ? 'LIST' : isImage ? 'IMAGE' : isText ? 'TEXT'
		: isLine ? (selected.dataset.mekuristComponent ?? 'Line').toUpperCase() : 'OBJECT';
	$('#object-symbol').textContent = isImage ? '▧' : isLine ? '╱' : isList ? '•' : 'T';
	setInputValue('#position-x', spec.position?.x ?? (selected.dataset.markdownPlacement ? 0 : Math.round(box.x)));
	setInputValue('#position-y', spec.position?.y ?? (selected.dataset.markdownPlacement ? 0 : Math.round(box.y)));
	setInputValue('#size-width', spec.size?.width ?? Math.round(box.width));
	setInputValue('#size-height', spec.size?.height ?? Math.round(box.height));
	setInputValue('#rotation', spec.rotation ?? (parseFloat(selected.style.rotate) || 0));
	updateStyleInspector();
	updateImageInspector();
	updateListInspector(selected, ids);
	updateArrangementInspector(ids);
	updateSelectionOverlay();
	syncObjectListSelection();
	updateCommandBars();
}

/** The Group, Ungroup and Lock buttons, and the geometry fields of locked objects. */
function updateArrangementInspector(ids: string[]) {
	const commands = selectionCommands(ids);
	const busy = Boolean(textEdit || currentState()?.conflict);
	$('#group-fields').hidden = !ids.length;
	$<HTMLButtonElement>('#group-objects').disabled = busy || !commands.group;
	$<HTMLButtonElement>('#ungroup-objects').disabled = busy || !commands.ungroup;
	const lockButton = $<HTMLButtonElement>('#lock-objects');
	lockButton.disabled = busy || !ids.length;
	lockButton.textContent = commands.unlock ? 'Unlock' : 'Lock';
	lockButton.title = commands.unlock ? `Unlock (${shortcutModifier}⇧L)` : `Lock (${shortcutModifier}L)`;
	setPressed(lockButton, commands.unlock);
	const groups = [...new Set(ids.map((id) => objectGroup(id)).filter(Boolean))];
	$('#group-state').textContent = [groups.join(', '), commands.unlock ? 'LOCKED' : ''].filter(Boolean).join(' · ');
	const locked = isLocked(selectedMovableId());
	for (const id of ['position-x', 'position-y', 'size-width', 'size-height', 'rotation']) {
		$<HTMLInputElement>(`#${id}`).disabled = Boolean(textEdit) || locked;
	}
	if (ids.length > 1 && !commands.group) $('#object-kind').textContent = 'GROUP';
}

type ListKind = 'bulleted' | 'numbered' | 'paragraphs';
const LIST_COMMANDS: Record<ListKind, string> = { bulleted: 'Bulleted list', numbered: 'Numbered list', paragraphs: 'Convert to paragraphs' };
const listFields = $('#list-fields');

/** A top-level Markdown paragraph or list, which the List buttons can convert. */
function listTarget(element: HTMLElement | null | undefined): { objectId: string; kind: ListKind } | undefined {
	const objectId = element?.dataset.objectId;
	if (!element || !objectId || !element.dataset.markdownPlacement) return undefined;
	if (element.dataset.textKind === 'paragraph') return { objectId, kind: 'paragraphs' };
	if (element.dataset.textKind === 'list') return { objectId, kind: element.tagName === 'OL' ? 'numbered' : 'bulleted' };
	return undefined;
}

/** Why the List buttons are disabled for a text object that is not a top-level paragraph or list. */
function listUnavailableReason(element: HTMLElement): string {
	if (element.dataset.textKind === 'heading') return 'Headings cannot become lists. Lists apply to paragraphs.';
	if (element.dataset.textKind === 'tableCell') return 'Table cells cannot hold lists.';
	if (element.dataset.textTarget) return 'Only top-level paragraphs and lists can change. Edit this one in the source file.';
	return 'Lists are Markdown blocks. This component holds inline text only; add a list with the List tool (B).';
}

function updateListInspector(selected: HTMLElement, ids: string[]) {
	listFields.hidden = !selected.matches(textObjectSelector) || ids.length > 1;
	if (listFields.hidden) return;
	const target = listTarget(selected);
	const busy = Boolean(textEdit || slideMutation || currentState()?.conflict);
	const reason = target ? '' : listUnavailableReason(selected);
	for (const button of listFields.querySelectorAll<HTMLButtonElement>('[data-list-kind]')) {
		const kind = button.dataset.listKind as ListKind;
		button.disabled = !target || busy;
		button.title = reason || button.getAttribute('aria-label')!;
		setPressed(button, target?.kind === kind);
	}
}

/** Convert the selected paragraph or list. The change is one source undo step. */
async function setListKind(to: ListKind) {
	const target = listTarget(selectedElement());
	if (!target || target.kind === to || textEdit) return;
	const result = await mutateSlideSource<{ objectId?: string }>('Could not change the list.', (state) => jsonRequest('api/list', 'PUT', {
		id: state.slide.id, revision: state.revision, objectId: target.objectId, to,
	}), LIST_COMMANDS[to]);
	if (result?.objectId) selectCanvasObject(result.objectId);
}

const textStyleFields = $('#text-style-fields');
const verticalAlignFields = $('#vertical-align-fields');
const appearanceFields = $('#appearance-fields');
const lineStyleFields = $('#line-style-fields');
const boxAppearanceFields = $('#box-appearance-fields');
const fontFamilySelect = $<HTMLSelectElement>('#style-font-family');
const fontWeightSelect = $<HTMLSelectElement>('#style-font-weight');
const SHADOW = '0 12px 32px rgba(15, 23, 42, 0.22)';

function movableElement() {
	return selectedElement()?.closest<HTMLElement>('[data-object-id]') ?? null;
}

function colorToHex(value: string): string | undefined {
	const trimmed = value.trim();
	if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
	if (/^#[0-9a-f]{3}$/i.test(trimmed)) return `#${[...trimmed.slice(1)].map((digit) => digit + digit).join('')}`.toLowerCase();
	const match = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+%?))?\s*\)$/i.exec(trimmed);
	if (!match) return undefined;
	const alpha = match[4] === undefined ? 1 : match[4].endsWith('%') ? parseFloat(match[4]) / 100 : Number(match[4]);
	if (alpha === 0) return undefined;
	return `#${match.slice(1, 4).map((part) => Number(part).toString(16).padStart(2, '0')).join('')}`;
}

function setFieldValue(id: string, value: string | number | undefined) {
	const input = $<HTMLInputElement>(`#${id}`);
	if (document.activeElement === input) return;
	input.value = value === undefined || (typeof value === 'number' && !Number.isFinite(value)) ? '' : String(value);
}

function setPressed(element: Element, pressed: boolean) {
	element.setAttribute('aria-pressed', String(pressed));
}

function styleValue(style: LayoutObject['style'], property: string) {
	return style && Object.hasOwn(style, property) ? style[property] : undefined;
}

/** Change layout style overrides on the selected object; `undefined` removes one. */
function setObjectStyle(changes: Record<string, string | number | undefined>) {
	const ids = selectionIds();
	const layout = currentLayout();
	if (!ids.length || !layout || textEdit || currentState()?.conflict) return;
	for (const id of ids) {
		const spec = layout.objects[id] ?? {};
		const style = { ...(spec.style ?? {}) };
		for (const [property, value] of Object.entries(changes)) {
			if (value === undefined || value === '') delete style[property];
			else style[property] = value;
		}
		if (Object.keys(style).length) spec.style = style;
		else delete spec.style;
		if (Object.keys(spec).length) layout.objects[id] = spec;
		else delete layout.objects[id];
	}
	markLayoutChanged();
}

type AlignEdge = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

/** Move objects by a canvas offset, whether they are free or offset from document flow. */
function offsetObject(id: string, element: HTMLElement, dx: number, dy: number) {
	const box = measureElement(element);
	const spec = objectLayout(id);
	const position = spec.position ?? (element.dataset.markdownPlacement ? { x: 0, y: 0 } : { x: box.x, y: box.y });
	spec.position = { x: Math.round(position.x + dx), y: Math.round(position.y + dy) };
}

/** Align the selection to its bounds, or a single object to the slide. */
function alignSelection(edge: AlignEdge) {
	if (!project || textEdit) return;
	const members = selectionIds().filter((id) => !isLocked(id)).map((id) => ({ id, element: movableById(id) }))
		.filter((member): member is { id: string; element: HTMLElement } => Boolean(member.element))
		.map((member) => ({ ...member, box: measureElement(member.element) }));
	if (!members.length) return;
	const bounds = members.length > 1 ? {
		left: Math.min(...members.map(({ box }) => box.x)),
		top: Math.min(...members.map(({ box }) => box.y)),
		right: Math.max(...members.map(({ box }) => box.x + box.width)),
		bottom: Math.max(...members.map(({ box }) => box.y + box.height)),
	} : { left: 0, top: 0, right: project.width, bottom: project.height };
	for (const { id, element, box } of members) {
		const dx = edge === 'left' ? bounds.left - box.x
			: edge === 'center' ? (bounds.left + bounds.right) / 2 - (box.x + box.width / 2)
			: edge === 'right' ? bounds.right - (box.x + box.width) : 0;
		const dy = edge === 'top' ? bounds.top - box.y
			: edge === 'middle' ? (bounds.top + bounds.bottom) / 2 - (box.y + box.height / 2)
			: edge === 'bottom' ? bounds.bottom - (box.y + box.height) : 0;
		if (Math.round(dx) || Math.round(dy)) offsetObject(id, element, dx, dy);
	}
	markLayoutChanged();
}

/** Give three or more objects equal gaps between their first and last. */
function distributeSelection(axis: 'horizontal' | 'vertical') {
	const horizontal = axis === 'horizontal';
	const members = selectionIds().filter((id) => !isLocked(id)).map((id) => ({ id, element: movableById(id) }))
		.filter((member): member is { id: string; element: HTMLElement } => Boolean(member.element))
		.map((member) => ({ ...member, box: measureElement(member.element) }))
		.sort((left, right) => horizontal ? left.box.x - right.box.x : left.box.y - right.box.y);
	if (members.length < 3 || textEdit) return;
	const start = horizontal ? members[0].box.x : members[0].box.y;
	const last = members.at(-1)!.box;
	const end = horizontal ? last.x + last.width : last.y + last.height;
	const total = members.reduce((sum, { box }) => sum + (horizontal ? box.width : box.height), 0);
	const gap = (end - start - total) / (members.length - 1);
	let cursor = start;
	for (const { id, element, box } of members) {
		const current = horizontal ? box.x : box.y;
		if (Math.round(cursor - current)) offsetObject(id, element, horizontal ? cursor - current : 0, horizontal ? 0 : cursor - current);
		cursor += (horizontal ? box.width : box.height) + gap;
	}
	markLayoutChanged();
}

function updateStyleInspector() {
	const element = movableElement();
	const id = element?.dataset.objectId;
	textStyleFields.hidden = appearanceFields.hidden = lineStyleFields.hidden = !element || !id;
	if (!element || !id) return;
	const style = currentLayout()?.objects[id]?.style;
	const computed = getComputedStyle(element);
	const isLine = element.matches(lineSelector);
	const isMedia = isLine || element.matches(`${imageSelector}, video, audio, [data-mekurist-component="Shape"]`);
	textStyleFields.hidden = isMedia;
	lineStyleFields.hidden = !isLine;
	// A line has no box to fill, border or shadow; it keeps opacity and stacking order.
	boxAppearanceFields.hidden = isLine;
	$('#style-shadow').hidden = isLine;
	for (const control of [...textStyleFields.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, button'),
		...appearanceFields.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button'),
		...lineStyleFields.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')]) {
		control.disabled = Boolean(textEdit || currentState()?.conflict);
	}
	if (isLine) updateLineInspector(element, style, computed);

	const family = styleValue(style, 'fontFamily');
	let custom = fontFamilySelect.querySelector<HTMLOptionElement>('option[data-custom]');
	if (family !== undefined && ![...fontFamilySelect.options].some((option) => !option.dataset.custom && option.value === String(family))) {
		if (!custom) {
			custom = document.createElement('option');
			custom.dataset.custom = 'true';
			fontFamilySelect.append(custom);
		}
		custom.value = String(family);
		custom.textContent = String(family).split(',')[0].replace(/['"]/g, '');
	} else custom?.remove();
	fontFamilySelect.value = family === undefined ? '' : String(family);
	const fontSize = parseFloat(computed.fontSize);
	setFieldValue('style-font-size', styleValue(style, 'fontSize') ?? Math.round(fontSize));
	const weight = styleValue(style, 'fontWeight');
	fontWeightSelect.value = weight !== undefined && [...fontWeightSelect.options].some((option) => option.value === String(weight)) ? String(weight) : '';
	setPressed($('#style-bold'), Number(weight ?? computed.fontWeight) >= 600);
	setPressed($('#style-italic'), String(styleValue(style, 'fontStyle') ?? computed.fontStyle) === 'italic');
	const decoration = String(styleValue(style, 'textDecoration') ?? computed.textDecorationLine);
	setPressed($('#style-underline'), decoration.includes('underline'));
	setPressed($('#style-strike'), decoration.includes('line-through'));
	const align = String(styleValue(style, 'textAlign') ?? computed.textAlign).replace('start', 'left').replace('end', 'right');
	for (const button of textStyleFields.querySelectorAll<HTMLElement>('[data-align]')) setPressed(button, button.dataset.align === align);
	// Vertical alignment places a text box's content in its box; other objects keep their content at the top.
	verticalAlignFields.hidden = !element.matches(textObjectSelector);
	const verticalAlign = currentLayout()?.objects[id]?.verticalAlign ?? 'top';
	for (const button of verticalAlignFields.querySelectorAll<HTMLElement>('[data-vertical-align]')) {
		setPressed(button, button.dataset.verticalAlign === verticalAlign);
	}
	const color = colorToHex(String(styleValue(style, 'color') ?? computed.color)) ?? '#000000';
	setFieldValue('style-color', color);
	$('#style-color-value').textContent = color;
	const lineHeight = styleValue(style, 'lineHeight') ?? (computed.lineHeight === 'normal' ? 1.2 : parseFloat(computed.lineHeight) / fontSize);
	setFieldValue('style-line-height', Math.round(Number(lineHeight) * 100) / 100);
	const spacing = styleValue(style, 'letterSpacing');
	const spacingEm = typeof spacing === 'string' && spacing.endsWith('em') ? parseFloat(spacing)
		: computed.letterSpacing === 'normal' ? 0 : parseFloat(computed.letterSpacing) / fontSize;
	setFieldValue('style-letter-spacing', Math.round(spacingEm * 1000) / 1000);

	const fill = colorToHex(String(styleValue(style, 'background') ?? computed.backgroundColor));
	setFieldValue('style-fill', fill ?? '#ffffff');
	$('#style-fill-value').textContent = fill ?? 'None';
	const hasBorder = computed.borderTopStyle !== 'none' && parseFloat(computed.borderTopWidth) > 0;
	const borderColor = hasBorder ? colorToHex(String(styleValue(style, 'borderColor') ?? computed.borderTopColor)) : undefined;
	setFieldValue('style-border-color', borderColor ?? '#000000');
	$('#style-border-color-value').textContent = borderColor ?? 'None';
	setFieldValue('style-border-width', hasBorder ? Math.round(parseFloat(computed.borderTopWidth)) : 0);
	setFieldValue('style-radius', Math.round(parseFloat(String(styleValue(style, 'borderRadius') ?? computed.borderTopLeftRadius)) || 0));
	setFieldValue('style-opacity', Math.round(Number(styleValue(style, 'opacity') ?? computed.opacity) * 100));
	setPressed($('#style-shadow'), Boolean(styleValue(style, 'boxShadow')));
}

function toggleBold() {
	const element = movableElement();
	if (!element) return;
	if (Number(getComputedStyle(element).fontWeight) < 600) {
		setObjectStyle({ fontWeight: 700 });
		return;
	}
	setObjectStyle({ fontWeight: undefined });
	if (Number(getComputedStyle(element).fontWeight) >= 600) setObjectStyle({ fontWeight: 400 });
}

function toggleItalic() {
	const element = movableElement();
	if (!element) return;
	if (getComputedStyle(element).fontStyle !== 'italic') {
		setObjectStyle({ fontStyle: 'italic' });
		return;
	}
	setObjectStyle({ fontStyle: undefined });
	if (getComputedStyle(element).fontStyle === 'italic') setObjectStyle({ fontStyle: 'normal' });
}

function toggleDecoration(line: 'underline' | 'line-through') {
	const element = movableElement();
	if (!element) return;
	const lines = new Set(getComputedStyle(element).textDecorationLine.split(/\s+/).filter((value) => value && value !== 'none'));
	if (lines.has(line)) lines.delete(line);
	else lines.add(line);
	setObjectStyle({ textDecoration: lines.size ? [...lines].join(' ') : 'none' });
}

function ensureBorder(changes: Record<string, string | number | undefined>) {
	const element = movableElement();
	if (!element) return changes;
	const computed = getComputedStyle(element);
	const hasBorder = computed.borderTopStyle !== 'none' && parseFloat(computed.borderTopWidth) > 0;
	return hasBorder ? changes : { borderStyle: 'solid', borderWidth: 2, ...changes };
}

function lineWidthOf(element: HTMLElement): number {
	const style = currentLayout()?.objects[element.dataset.objectId ?? '']?.style;
	return parseLineWidth(styleValue(style, LINE_WIDTH_PROPERTY)) ??
		parseLineWidth(getComputedStyle(element).getPropertyValue(LINE_WIDTH_PROPERTY)) ?? DEFAULT_LINE_WIDTH;
}

function lineDashOf(element: HTMLElement): string {
	const style = currentLayout()?.objects[element.dataset.objectId ?? '']?.style;
	const value = styleValue(style, LINE_STYLE_PROPERTY) ?? getComputedStyle(element).getPropertyValue(LINE_STYLE_PROPERTY).trim();
	return isLineDash(value) ? value : DEFAULT_LINE_DASH;
}

function updateLineInspector(element: HTMLElement, style: LayoutObject['style'], computed: CSSStyleDeclaration) {
	const color = colorToHex(String(styleValue(style, 'color') ?? computed.color)) ?? '#000000';
	setFieldValue('line-color', color);
	$('#line-color-value').textContent = color;
	setFieldValue('line-width', lineWidthOf(element));
	const dash = lineDashOf(element);
	for (const button of lineStyleFields.querySelectorAll<HTMLElement>('[data-line-dash-option]')) setPressed(button, button.dataset.lineDashOption === dash);
	// Arrowheads are a prop in the slide source, so they change one object at a time.
	for (const button of lineStyleFields.querySelectorAll<HTMLButtonElement>('[data-line-head-option]')) {
		setPressed(button, button.dataset.lineHeadOption === element.dataset.lineHead);
		if (selectionIds().length > 1 || slideMutation) button.disabled = true;
	}
}

/** Set the stroke width of the selected lines and fit their boxes to the arrowheads. */
function setLineWidth(value: number) {
	if (!currentLayout() || textEdit || currentState()?.conflict) return;
	const width = Math.min(64, Math.max(1, Math.round(value * 2) / 2));
	let changed = false;
	for (const id of selectionIds()) {
		const element = movableById(id);
		if (!isLineElement(element)) continue;
		const previous = lineWidthOf(element);
		const box = lineBox(element, id);
		const spec = objectLayout(id);
		spec.style = { ...(spec.style ?? {}), [LINE_WIDTH_PROPERTY]: width };
		// Grow the box to hold the arrowheads; shrink it only while it has the automatic height.
		const height = lineBoxHeight(width);
		if (height !== box.height && (height > box.height || box.height === lineBoxHeight(previous))) {
			const next = resizeLineBox(box, height);
			spec.position = { x: next.x, y: next.y };
			spec.size = { width: next.width, height: next.height };
		}
		changed = true;
	}
	if (changed) markLayoutChanged();
}

function setLineDash(dash: string) {
	if (!isLineDash(dash)) return;
	setObjectStyle({ [LINE_STYLE_PROPERTY]: dash === DEFAULT_LINE_DASH ? undefined : dash });
	// A dash written in the MDX source still applies once the override is gone.
	const element = movableElement();
	if (dash === DEFAULT_LINE_DASH && isLineElement(element) && lineDashOf(element) !== dash) setObjectStyle({ [LINE_STYLE_PROPERTY]: dash });
}

/** Write the arrowheads as the `head` prop of the selected line, leaving it out when it is the component's default. */
async function setLineHead(head: LineHead) {
	const element = movableElement();
	const id = selectedMovableId();
	const component = element?.dataset.mekuristComponent;
	if (!id || !isLineElement(element) || !isLineComponent(component) || element.dataset.lineHead === head || textEdit) return;
	const value = head === DEFAULT_LINE_HEAD[component] ? null : head;
	const result = await mutateSlideSource('Could not change the arrowheads.', (state) => jsonRequest('api/object-attributes', 'PUT', {
		id: state.slide.id, revision: state.revision, objectId: id, name: 'head', value,
	}), 'Change arrowheads');
	if (result && movableById(id)) selectCanvasObject(id);
}

function bindLineControls() {
	$<HTMLInputElement>('#line-color').addEventListener('input', (event) => setObjectStyle({ color: (event.target as HTMLInputElement).value }));
	$<HTMLInputElement>('#line-width').addEventListener('input', (event) => {
		const value = (event.target as HTMLInputElement).valueAsNumber;
		if (Number.isFinite(value) && value > 0) setLineWidth(value);
	});
	for (const button of lineStyleFields.querySelectorAll<HTMLButtonElement>('[data-line-dash-option]')) {
		button.addEventListener('click', () => setLineDash(button.dataset.lineDashOption ?? ''));
	}
	for (const button of lineStyleFields.querySelectorAll<HTMLButtonElement>('[data-line-head-option]')) {
		button.addEventListener('click', () => {
			const head = button.dataset.lineHeadOption;
			if (isLineHead(head)) void setLineHead(head);
		});
	}
}

function arrangeSelected(order: 'front' | 'forward' | 'backward' | 'back') {
	const id = selectedMovableId();
	const element = movableElement();
	const canvas = element?.closest<HTMLElement>('.slide-canvas');
	if (!id || !element || !canvas) return;
	const zIndex = (target: HTMLElement) => {
		const spec = currentLayout()?.objects[target.dataset.objectId ?? '']?.zIndex;
		return spec ?? (Number.parseInt(getComputedStyle(target).zIndex, 10) || 0);
	};
	const others = [...canvas.querySelectorAll<HTMLElement>('[data-object-id]')]
		.filter((peer) => peer !== element && !peer.contains(element) && !element.contains(peer)).map(zIndex);
	const current = zIndex(element);
	const next = order === 'front' ? Math.max(current, ...others.map((value) => value + 1))
		: order === 'back' ? Math.min(current, ...others.map((value) => value - 1))
		: current + (order === 'forward' ? 1 : -1);
	const spec = objectLayout(id);
	spec.zIndex = next;
	markLayoutChanged();
}

/** Which group and lock commands apply to these objects. */
function selectionCommands(ids: string[]) {
	const objects = currentLayout()?.objects ?? {};
	const groups = new Set(ids.map((id) => objectGroup(id)));
	// Group needs two objects that are not already exactly one group.
	const oneGroup = groups.size === 1 && !groups.has(undefined) && groupMembers([...groups][0]!).every((id) => ids.includes(id));
	return {
		group: ids.length > 1 && !oneGroup,
		ungroup: ids.some((id) => objects[id]?.group),
		unlock: ids.length > 0 && ids.every((id) => objects[id]?.locked),
	};
}

/** Run a layout change on the selection as its own undo step. */
function changeSelectionLayout(label: string, change: (ids: string[], layout: Layout) => boolean) {
	const state = currentState();
	const ids = selectionIds();
	if (!state || !ids.length || textEdit || state.conflict) return;
	commitLayoutHistory(state);
	const existing = new Set(Object.keys(state.draft.objects).filter((id) => Object.keys(state.draft.objects[id]).length));
	if (!change(ids, state.draft)) return;
	// Drop entries this change emptied or created without fields.
	for (const [id, spec] of Object.entries(state.draft.objects)) {
		if (!Object.keys(spec).length && (existing.has(id) || ids.includes(id))) delete state.draft.objects[id];
	}
	markLayoutChanged();
	commitLayoutHistory(state, label);
}

/** Put the selected objects in a new group. Objects that were in other groups leave them. */
function groupSelection() {
	if (!selectionCommands(selectionIds()).group) return;
	changeSelectionLayout('Group', (ids, layout) => {
		const group = nextGroupId(layout.objects);
		for (const id of ids) (layout.objects[id] ??= {}).group = group;
		layout.objects = dropLoneGroups(layout.objects);
		enteredGroup = undefined;
		showToast(`Grouped ${ids.length} objects`);
		return true;
	});
}

/** Dissolve every group that has a selected member. The members stay selected. */
function ungroupSelection() {
	changeSelectionLayout('Ungroup', (ids, layout) => {
		const groups = new Set(ids.map((id) => layout.objects[id]?.group).filter(Boolean));
		if (!groups.size) return false;
		for (const spec of Object.values(layout.objects)) if (spec.group && groups.has(spec.group)) delete spec.group;
		enteredGroup = undefined;
		return true;
	});
}

/**
 * Place the content of every selected text box at the top, middle or bottom
 * of its box, as one undo step. `top` is the default and removes the field.
 */
function setVerticalAlign(align: VerticalAlign) {
	changeSelectionLayout('Vertical alignment', (ids, layout) => {
		const texts = ids.filter((id) => movableById(id)?.matches(textObjectSelector));
		const changing = texts.filter((id) => (layout.objects[id]?.verticalAlign ?? 'top') !== align);
		for (const id of changing) {
			const spec = layout.objects[id] ??= {};
			if (align === 'top') delete spec.verticalAlign;
			else spec.verticalAlign = align;
		}
		return changing.length > 0;
	});
}

/** Lock or unlock every selected object. */
function setSelectionLocked(locked: boolean) {
	changeSelectionLayout(locked ? 'Lock' : 'Unlock', (ids, layout) => {
		const changing = ids.filter((id) => Boolean(layout.objects[id]?.locked) !== locked);
		for (const id of changing) {
			const spec = layout.objects[id] ??= {};
			if (locked) spec.locked = true;
			else delete spec.locked;
		}
		return changing.length > 0;
	});
}

function bindStyleControls() {
	fontFamilySelect.addEventListener('change', () => setObjectStyle({ fontFamily: fontFamilySelect.value || undefined }));
	fontWeightSelect.addEventListener('change', () => setObjectStyle({ fontWeight: fontWeightSelect.value ? Number(fontWeightSelect.value) : undefined }));
	const numeric = (id: string, apply: (value: number) => Record<string, string | number | undefined>) => {
		$<HTMLInputElement>(`#${id}`).addEventListener('input', (event) => {
			const value = (event.target as HTMLInputElement).valueAsNumber;
			if (Number.isFinite(value)) setObjectStyle(apply(value));
		});
	};
	numeric('style-font-size', (value) => ({ fontSize: Math.max(1, value) }));
	numeric('style-line-height', (value) => ({ lineHeight: Math.max(0.5, value) }));
	numeric('style-letter-spacing', (value) => ({ letterSpacing: `${value}em` }));
	numeric('style-border-width', (value) => ensureBorder({ borderWidth: Math.max(0, value), borderStyle: value > 0 ? 'solid' : 'none' }));
	numeric('style-radius', (value) => ({ borderRadius: Math.max(0, value) }));
	numeric('style-opacity', (value) => ({ opacity: Math.min(1, Math.max(0, value / 100)) }));
	$<HTMLInputElement>('#style-color').addEventListener('input', (event) => setObjectStyle({ color: (event.target as HTMLInputElement).value }));
	$<HTMLInputElement>('#style-fill').addEventListener('input', (event) => setObjectStyle({ background: (event.target as HTMLInputElement).value }));
	$<HTMLInputElement>('#style-border-color').addEventListener('input', (event) => setObjectStyle(ensureBorder({ borderColor: (event.target as HTMLInputElement).value })));
	for (const button of document.querySelectorAll<HTMLButtonElement>('[data-clear]')) {
		button.addEventListener('click', (event) => {
			event.preventDefault();
			if (button.dataset.clear === 'background') setObjectStyle({ background: 'transparent' });
			else setObjectStyle({ borderColor: undefined, borderWidth: undefined, borderStyle: 'none' });
		});
	}
	$('#style-bold').addEventListener('click', toggleBold);
	$('#style-italic').addEventListener('click', toggleItalic);
	$('#style-underline').addEventListener('click', () => toggleDecoration('underline'));
	$('#style-strike').addEventListener('click', () => toggleDecoration('line-through'));
	for (const button of textStyleFields.querySelectorAll<HTMLButtonElement>('[data-align]')) {
		button.addEventListener('click', () => setObjectStyle({ textAlign: button.dataset.align }));
	}
	for (const button of verticalAlignFields.querySelectorAll<HTMLButtonElement>('[data-vertical-align]')) {
		button.addEventListener('click', () => setVerticalAlign(button.dataset.verticalAlign as VerticalAlign));
	}
	$('#style-shadow').addEventListener('click', () => {
		const style = currentLayout()?.objects[selectedMovableId() ?? '']?.style;
		setObjectStyle({ boxShadow: styleValue(style, 'boxShadow') ? undefined : SHADOW });
	});
	for (const button of appearanceFields.querySelectorAll<HTMLButtonElement>('[data-order]')) {
		button.addEventListener('click', () => arrangeSelected(button.dataset.order as 'front'));
	}
	for (const button of document.querySelectorAll<HTMLButtonElement>('[data-align-objects]')) {
		button.addEventListener('click', () => alignSelection(button.dataset.alignObjects as AlignEdge));
	}
	for (const button of document.querySelectorAll<HTMLButtonElement>('[data-distribute]')) {
		button.addEventListener('click', () => distributeSelection(button.dataset.distribute as 'horizontal'));
	}
	$('#group-objects').addEventListener('click', groupSelection);
	$('#ungroup-objects').addEventListener('click', ungroupSelection);
	$('#lock-objects').addEventListener('click', () => setSelectionLocked(!selectionCommands(selectionIds()).unlock));
	for (const button of listFields.querySelectorAll<HTMLButtonElement>('[data-list-kind]')) {
		button.addEventListener('click', () => void setListKind(button.dataset.listKind as ListKind));
	}
	bindLineControls();
	bindCropControls();
}

function updateTextEditHint(selected = selectedElement()) {
	const state = currentState();
	textEditHint.hidden = !selected?.matches(textObjectSelector) || (!textEdit && selectionIds().length > 1);
	textEditHint.textContent = 'Double-click the text or press Enter to edit.';
	if (textEdit) {
		const kind = selected?.dataset.textKind;
		if (kind === 'tableCell') textEditHint.textContent = 'Enter to save · Tab / Shift+Tab to move between cells · Esc to cancel';
		else if (kind === 'list') textEditHint.textContent = `Enter for a new item · Tab / Shift+Tab to indent · ${shortcutModifier}Enter to save · Esc to cancel`;
		else if (kind !== 'heading') textEditHint.textContent = 'Enter to save · Shift+Enter for a new line · Esc to cancel';
		else textEditHint.textContent = 'Enter to save · Esc to cancel';
	}
	else if (state?.saving || state?.conflict) {
		textEditHint.textContent = 'Resolve layout changes before editing text.';
	} else if (selected?.dataset.textKind === 'tableCell') {
		textEditHint.textContent = 'Double-click to edit the cell. Drag the table handle to move the table.';
	}
	for (const field of objectProperties.querySelectorAll('input')) field.disabled = Boolean(textEdit);
}

function setTextMessage(element: HTMLElement, message = '') {
	element.textContent = message;
	element.hidden = !message;
}

function createInlineTextField(object: HTMLElement, value: string, runs?: InlineTextRun[]) {
	const canvas = viewport.querySelector<HTMLElement>('.slide-canvas')!;
	const box = measureElement(object);
	const appearance = getComputedStyle(object);
	const input = runs ? document.createElement('div') : document.createElement('textarea');
	input.className = 'editor-inline-text';
	input.setAttribute('aria-label', 'Text');
	input.setAttribute('aria-describedby', 'text-edit-hint text-editor-error');
	if (input instanceof HTMLTextAreaElement) input.value = value;
	else if (runs) {
		input.contentEditable = 'true';
		input.setAttribute('role', 'textbox');
		input.setAttribute('aria-multiline', 'true');
		mountRichText(input, runs);
	}
	Object.assign(input.style, {
		left: `${box.x}px`,
		top: `${box.y}px`,
		width: `${Math.max(1, box.width || 120)}px`,
		backgroundColor: appearance.backgroundColor,
		color: appearance.color,
		direction: appearance.direction,
		fontFamily: appearance.fontFamily,
		fontSize: appearance.fontSize,
		fontStyle: appearance.fontStyle,
		fontWeight: appearance.fontWeight,
		letterSpacing: appearance.letterSpacing,
		lineHeight: appearance.lineHeight,
		padding: appearance.padding,
		textAlign: appearance.textAlign,
		textTransform: appearance.textTransform,
		// Middle and bottom aligned text stays where it is while it is edited.
		alignContent: appearance.alignContent,
	});
	object.classList.add('editor-text-source');
	canvas.append(input);
	// A textarea ignores align-content, so its free space goes above the text as padding instead.
	const alignContent = appearance.alignContent.replace(/^(?:safe|unsafe)\s+/, '');
	const freeSpaceAbove = input instanceof HTMLTextAreaElement
		? alignContent === 'center' ? 0.5 : alignContent === 'end' || alignContent === 'flex-end' ? 1 : 0
		: 0;
	const fitText = () => {
		const previousScroll = input.scrollTop;
		input.style.height = '0px';
		input.style.paddingTop = appearance.paddingTop;
		// Measure the content as if it were top aligned; aligned overflow would not count.
		input.style.alignContent = 'normal';
		const contentHeight = input.scrollHeight;
		input.style.alignContent = appearance.alignContent;
		input.style.height = `${Math.max(box.height, Math.min(contentHeight, canvas.clientHeight - box.y))}px`;
		if (freeSpaceAbove) {
			input.style.paddingTop = `${parseFloat(appearance.paddingTop) + Math.max(0, box.height - contentHeight) * freeSpaceAbove}px`;
		}
		input.scrollTop = previousScroll;
	};
	input.addEventListener('input', fitText);
	fitText();
	input.focus({ preventScroll: true });
	if (input instanceof HTMLTextAreaElement) input.setSelectionRange(value.length, value.length);
	else document.getSelection()?.collapse(input, input.childNodes.length);
	return input;
}

function endTextEdit(restoreFocus = true) {
	const session = textEdit;
	if (!session) return;
	textEdit = undefined;
	session.input?.remove();
	session.object.classList.remove('editor-text-source');
	setTextMessage(textStatus);
	setTextMessage(textError);
	updateSaveStatus();
	updateSelectionOverlay();
	const state = slideStates.get(session.slideId);
	if (state) scheduleLayoutSave(state);
	if (restoreFocus) session.object.focus({ preventScroll: true });
}

function finishTextEditThen(action: () => void) {
	const session = textEdit;
	if (!session) return;
	if (!session.input) {
		endTextEdit(false);
		action();
		return;
	}
	if (!session.revision) {
		session.input.focus({ preventScroll: true });
		return;
	}
	session.afterSave = action;
	void saveText();
}

async function openTextEditor(object: HTMLElement, options: { selectAll?: boolean } = {}) {
	const state = currentState();
	const selectionId = canvasObjectId(object);
	if (!selectionId || !state || !canvasReady() || textEdit || state.conflict || slideMutation) return;
	if (state.saving) {
		await state.savePromise;
		const selected = selectedElement();
		if (state !== currentState() || selectedObjectId !== selectionId || !selected?.matches(textObjectSelector) ||
			textEdit || !canvasReady() || state.saving || state.conflict || slideMutation) return;
		object = selected;
	}
	window.clearTimeout(state.saveTimer);
	const id = object.dataset.textTarget ?? selectionId;
	selectedObjectId = selectionId;
	const session: TextEditSession = { slideId: state.slide.id, objectId: id, object, saving: false };
	textEdit = session;
	updateSelectionInspector();
	setTextMessage(textError);
	setTextMessage(textStatus, 'Loading text…');
	try {
		const query = new URLSearchParams({ id: session.slideId, objectId: session.objectId });
		const response = await fetch(`${api('api/text')}?${query}`, { cache: 'no-store' });
		const body = await response.json().catch(() => null) as { text?: unknown; revision?: unknown; runs?: InlineTextRun[]; error?: string } | null;
		if (textEdit !== session) return;
		if (!response.ok || typeof body?.text !== 'string' || typeof body.revision !== 'string') {
			throw new Error(body?.error || 'Could not load the editable text.');
		}
		if (state.dirty && body.revision !== state.revision) {
			endTextEdit();
			setTextMessage(textError, 'This slide changed on disk. Resolve the layout conflict before editing text.');
			void refreshProject();
			return;
		}
		session.input = createInlineTextField(object, body.text, body.runs);
		session.revision = body.revision;
		if (options.selectAll) {
			const firstLine = body.text.split('\n')[0];
			const item = object.dataset.textKind === 'list' ? parseListLine(firstLine) : undefined;
			if (session.input instanceof HTMLTextAreaElement && item) session.input.setSelectionRange(item.contentStart, firstLine.length);
			else if (session.input instanceof HTMLTextAreaElement) session.input.select();
			else document.getSelection()?.selectAllChildren(session.input);
		}
		updateSaveStatus();
		setTextMessage(textStatus);
	} catch (error) {
		if (textEdit !== session) return;
		endTextEdit();
		setTextMessage(textError, error instanceof Error ? error.message : 'Could not load the editable text.');
	}
}

async function saveText() {
	const session = textEdit;
	const input = session?.input;
	if (!session?.revision || !input || session.saving) return;
	session.saving = true;
	const runs = input instanceof HTMLTextAreaElement ? undefined : readRichText(input);
	const text = input instanceof HTMLTextAreaElement ? input.value : runs!.map((run) => run.text).join('');
	if (input instanceof HTMLTextAreaElement) input.readOnly = true;
	else input.contentEditable = 'false';
	updateSaveStatus();
	setTextMessage(textError);
	setTextMessage(textStatus, 'Saving text…');
	try {
		const response = await fetch(api('api/text'), {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ id: session.slideId, objectId: session.objectId, revision: session.revision, text, runs }),
		});
		const body = await response.json().catch(() => null) as (Project & { error?: string }) | null;
		if (response.status === 409) {
			session.revision = undefined;
			throw new Error('This slide changed on disk. Copy your text, then press Esc and reopen it to load the latest version.');
		}
		if (!response.ok || !body || body.error) throw new Error(body?.error || 'Could not save the text.');
		const textState = slideStates.get(session.slideId);
		const before = textState ? slideSnapshot(textState.slide) : undefined;
		const beforeRevision = textState?.slide.revision;
		installProject(body, session.slideId);
		const afterSlide = slideStates.get(session.slideId)?.slide;
		if (before && beforeRevision && afterSlide && afterSlide.revision !== beforeRevision) {
			pushHistory({ kind: 'source', label: 'Edit text', slideId: session.slideId, before, after: slideSnapshot(afterSlide), beforeRevision, afterRevision: afterSlide.revision });
		}
		if (currentId === session.slideId) await renderActiveSlide();
		const afterSave = session.afterSave;
		endTextEdit(false);
		if (afterSave) afterSave();
		else selectedElement()?.focus({ preventScroll: true });
		showToast('Text saved');
	} catch (error) {
		session.afterSave = undefined;
		setTextMessage(textError, error instanceof Error ? error.message : 'Could not save the text.');
	} finally {
		if (textEdit === session) {
			session.saving = false;
			if (input instanceof HTMLTextAreaElement) input.readOnly = false;
			else input.contentEditable = 'true';
			input.focus({ preventScroll: true });
			updateSaveStatus();
			setTextMessage(textStatus);
		}
	}
}

/**
 * Enter, Shift+Enter, Tab, Shift+Tab and Backspace in a list being edited. The
 * commands work on the Markdown lines; see packages/core/list-lines.ts.
 */
function handleListKey(event: KeyboardEvent, input: HTMLTextAreaElement) {
	if (textEdit?.saving) {
		event.preventDefault();
		return;
	}
	const edit: ListEdit = { text: input.value, start: input.selectionStart, end: input.selectionEnd };
	const result = event.key === 'Tab' ? (event.shiftKey ? listOutdent(edit) : listIndent(edit))
		: event.key === 'Enter' ? (event.shiftKey ? listLineBreak(edit) : listEnter(edit))
		: event.shiftKey ? undefined : listBackspace(edit);
	// Tab always stays in the field; other keys fall back to plain text editing.
	if (!result && event.key !== 'Tab') return;
	event.preventDefault();
	if (!result) return;
	replaceFieldText(input, result.text);
	input.setSelectionRange(result.start, result.end);
	if (result.commit) void saveText();
}

/** Replace the changed part of a text field so the browser's own undo keeps working. */
function replaceFieldText(input: HTMLTextAreaElement, text: string) {
	const current = input.value;
	if (current === text) return;
	let start = 0;
	while (start < current.length && start < text.length && current[start] === text[start]) start++;
	let end = 0;
	while (end < current.length - start && end < text.length - start && current[current.length - 1 - end] === text[text.length - 1 - end]) end++;
	input.setSelectionRange(start, current.length - end);
	const insertion = text.slice(start, text.length - end);
	const inserted = insertion ? document.execCommand('insertText', false, insertion) : document.execCommand('delete');
	if (!inserted || input.value !== text) {
		input.value = text;
		input.dispatchEvent(new Event('input'));
	}
}

function readableObjectName(element: HTMLElement) {
	if (isLineElement(element) && !element.getAttribute('aria-label')) return element.dataset.mekuristComponent ?? 'Line';
	const text = (element.getAttribute('aria-label') || element.textContent || '').replace(/\s+/g, ' ').trim();
	return text || (isImageElement(element) ? 'Image' : 'Text object');
}

function setInputValue(selector: string, value: number) {
	const input = $(selector) as HTMLInputElement;
	if (document.activeElement !== input) input.value = String(Math.round(value));
}

function updateSelectionOverlay() {
	const canvas = viewport.querySelector<HTMLElement>('.slide-canvas');
	canvas?.querySelectorAll('.editor-group-outline, .editor-group-bounds').forEach((outline) => outline.remove());
	if (canvas) {
		const place = (outline: HTMLElement, box: Box) => {
			Object.assign(outline.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` });
			canvas.append(outline);
		};
		const ids = selectionIds();
		for (const id of ids.slice(1)) {
			const element = movableById(id);
			if (!element) continue;
			const outline = document.createElement('div');
			outline.className = 'editor-group-outline';
			outline.dataset.outlineFor = id;
			outline.classList.toggle('is-locked', isLocked(id));
			place(outline, measureElement(element));
		}
		// A frame around every group that has a selected member.
		for (const group of new Set(ids.map((id) => objectGroup(id)).filter((value): value is string => Boolean(value)))) {
			const boxes = groupMembers(group).map((id) => measureElement(movableById(id)!));
			const left = Math.min(...boxes.map((box) => box.x));
			const top = Math.min(...boxes.map((box) => box.y));
			const bounds = document.createElement('div');
			bounds.className = 'editor-group-bounds';
			bounds.dataset.group = group;
			bounds.classList.toggle('is-entered', group === enteredGroup);
			bounds.setAttribute('aria-hidden', 'true');
			place(bounds, {
				x: left,
				y: top,
				width: Math.max(...boxes.map((box) => box.x + box.width)) - left,
				height: Math.max(...boxes.map((box) => box.y + box.height)) - top,
			});
		}
	}
	const selected = selectedElement();
	if (!canvas || !selected || !project) {
		canvas?.querySelector('.editor-selection-overlay')?.remove();
		return;
	}
	let overlay = canvas.querySelector<HTMLElement>('.editor-selection-overlay');
	if (!overlay) {
		overlay = document.createElement('div');
		overlay.className = 'editor-selection-overlay';
		overlay.innerHTML = '<span class="selection-tag"></span><span class="selection-lock" role="img" aria-label="Locked" title="Locked"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></svg></span><button class="editor-resize-handle" type="button" data-editor-resize-handle aria-label="Resize selected object" title="Resize selected object"></button><button class="editor-table-move-handle" type="button" data-editor-move-table aria-label="Move table" title="Move table">✥</button>' +
			'<button class="editor-line-handle" type="button" data-editor-line-handle="start" aria-label="Move the start point" title="Drag to move the start point. Hold Shift to snap the angle."></button>' +
			'<button class="editor-line-handle" type="button" data-editor-line-handle="end" aria-label="Move the end point" title="Drag to move the end point. Hold Shift to snap the angle."></button>';
		canvas.append(overlay);
	}
	const box = measureElement(selected);
	overlay.style.left = `${box.x}px`;
	overlay.style.top = `${box.y}px`;
	overlay.style.width = `${box.width}px`;
	overlay.style.height = `${box.height}px`;
	overlay.querySelector('.selection-tag')!.textContent = selected.dataset.textKind === 'tableCell' ? 'Cell' : selected.dataset.textKind === 'list' ? 'List'
		: selected.matches('table') ? 'Table' : selected.dataset.textTarget ? 'Text' : selectedObjectId;
	const locked = isLocked(selectedMovableId());
	overlay.classList.toggle('is-locked', locked);
	overlay.querySelector<HTMLElement>('.selection-lock')!.hidden = !locked;
	const line = isLineElement(selected) && selectionIds().length === 1 && !locked ? lineEndpoints(lineBox(selected, selectedObjectId)) : undefined;
	overlay.classList.toggle('is-line', isLineElement(selected));
	overlay.style.setProperty('--line-handle-size', `${12 / (activeScale() || 1)}px`);
	for (const handle of overlay.querySelectorAll<HTMLElement>('[data-editor-line-handle]')) {
		const point = line?.[handle.dataset.editorLineHandle as LineEnd];
		handle.hidden = !point || Boolean(textEdit);
		if (point) {
			handle.style.left = `${point.x - box.x}px`;
			handle.style.top = `${point.y - box.y}px`;
		}
	}
	overlay.querySelector<HTMLElement>('[data-editor-resize-handle]')!.hidden = !selected.dataset.objectId || Boolean(selected.dataset.markdownPlacement) ||
		selectionIds().length > 1 || locked || isLineElement(selected);
	overlay.querySelector<HTMLElement>('[data-editor-move-table]')!.hidden = !selectedMarkdownTable() || Boolean(textEdit) || locked;
}

const imageFields = $('#image-fields');
const cropBar = $('#crop-bar');
const cropZoomInput = $<HTMLInputElement>('#crop-zoom');

/** The selected Image if it can be cropped now: a single, unlocked standard Image. */
function croppableSelection(): HTMLElement | null {
	const element = movableElement();
	const state = currentState();
	if (!element?.matches(croppableSelector) || !state || state.conflict || textEdit || slideMutation || drag) return null;
	if (selectionIds().length !== 1 || isLocked(element.dataset.objectId)) return null;
	return element;
}

/** The Image section of the Inspector: Crop and Reset crop. */
function updateImageInspector() {
	const element = movableElement();
	const single = Boolean(element?.matches(croppableSelector)) && selectionIds().length === 1;
	imageFields.hidden = !single;
	if (!single || !element) return;
	const crop = effectiveCrop(currentLayout()?.objects[element.dataset.objectId ?? '']);
	const croppable = Boolean(croppableSelection());
	$<HTMLButtonElement>('#crop-image').disabled = !croppable || Boolean(cropEdit);
	$<HTMLButtonElement>('#reset-crop').disabled = !croppable || !crop || Boolean(cropEdit);
	$('#image-crop-state').textContent = crop ? 'CROPPED' : '';
}

/** Start crop editing on the selected image. */
async function beginCropEdit() {
	const element = croppableSelection();
	const state = currentState();
	if (cropEdit || !element || !state || !project) return;
	const image = innerImage(element);
	if (!image) return;
	if (!image.complete || !image.naturalWidth) {
		try {
			await image.decode();
		} catch {
			showToast('The image could not be loaded.');
			return;
		}
	}
	if (cropEdit || croppableSelection() !== element || currentState() !== state || !image.naturalWidth) return;
	const objectId = element.dataset.objectId!;
	// Earlier changes become their own undo step, so the crop is one step.
	commitLayoutHistory(state);
	const box = lineBox(element, objectId);
	const natural = { width: image.naturalWidth, height: image.naturalHeight };
	const original = effectiveCrop(state.draft.objects[objectId]);
	const view = cropViewFrom(original, box, natural);
	const canvas = element.closest<HTMLElement>('.slide-canvas')!;
	const overlay = document.createElement('div');
	overlay.className = 'editor-crop-overlay';
	overlay.dataset.editorCrop = objectId;
	const source = image.currentSrc || image.src;
	const ghost = document.createElement('img');
	ghost.className = 'editor-crop-ghost';
	const visible = document.createElement('img');
	for (const copy of [ghost, visible]) {
		copy.src = source;
		copy.alt = '';
		copy.draggable = false;
		Object.assign(copy.style, CROPPED_IMAGE_STYLE);
	}
	const frame = document.createElement('div');
	frame.className = 'editor-crop-window';
	frame.append(visible);
	const outline = document.createElement('div');
	outline.className = 'editor-crop-frame';
	overlay.append(ghost, frame, outline);
	Object.assign(overlay.style, {
		left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px`, rotate: `${box.rotation}deg`,
	});
	canvas.append(overlay);
	canvas.classList.add('is-cropping');
	element.toggleAttribute('data-editor-cropping', true);
	cropEdit = { slideId: state.slide.id, objectId, element, natural, box, original, initial: view, view, overlay };
	cropZoomInput.max = String(Math.max(MAX_CROP_ZOOM * 100, Math.ceil(cropZoom(view, box, natural) * 100)));
	cropBar.hidden = false;
	window.addEventListener('pointerdown', onCropPointerDown, true);
	renderCropEdit();
	updateSelectionInspector();
}

function renderCropEdit() {
	if (!cropEdit) return;
	const { view, box, natural, overlay } = cropEdit;
	for (const [property, value] of Object.entries(cropVariables(cropFromView(view, box, natural)))) overlay.style.setProperty(property, value);
	const zoom = Math.round(cropZoom(view, box, natural) * 100);
	if (document.activeElement !== cropZoomInput) cropZoomInput.value = String(zoom);
	$('#crop-zoom-value').textContent = `${zoom}%`;
}

/**
 * End crop editing. Applying writes the crop as one undo step, unless it did
 * not change; a crop of the whole image removes the `crop` field.
 */
function endCropEdit(apply: boolean) {
	const session = cropEdit;
	if (!session) return;
	cropEdit = undefined;
	window.removeEventListener('pointerdown', onCropPointerDown, true);
	window.removeEventListener('pointermove', onCropPointerMove);
	window.removeEventListener('pointerup', onCropPointerUp);
	window.removeEventListener('pointercancel', onCropPointerUp);
	session.overlay.closest('.slide-canvas')?.classList.remove('is-cropping');
	session.overlay.remove();
	session.element.removeAttribute('data-editor-cropping');
	cropBar.hidden = true;
	const state = slideStates.get(session.slideId);
	if (apply && state && currentState() === state && session.element.isConnected) {
		const { view, box, natural, original, initial } = session;
		const next = storedCrop(view, box, natural);
		const unchanged = original
			? sameCrop(next, original)
			: !next || sameCrop(cropFromView(view, box, natural), cropFromView(initial, box, natural));
		if (!unchanged) {
			const spec = objectLayout(session.objectId);
			if (next) spec.crop = next;
			else delete spec.crop;
			// The region fills the object's box, so a crop needs a size.
			spec.size ??= { width: Math.round(box.width), height: Math.round(box.height) };
			markLayoutChanged();
			commitLayoutHistory(state, 'Crop');
		}
	}
	const element = movableById(session.objectId);
	if (element && selectedMovableId() === session.objectId) element.focus({ preventScroll: true });
	updateSelectionInspector();
}

/** Remove the crop and show the whole image where it is, by growing the box around it. */
function resetCrop() {
	const element = croppableSelection();
	const state = currentState();
	const objectId = element?.dataset.objectId;
	if (!element || !state || !objectId || cropEdit) return;
	const spec = state.draft.objects[objectId];
	if (!spec?.crop) return;
	commitLayoutHistory(state);
	const crop = effectiveCrop(spec);
	if (crop) {
		const box = uncroppedBox(lineBox(element, objectId), crop);
		spec.size = { width: box.width, height: box.height };
		if (spec.position) spec.position = { x: box.x, y: box.y };
	}
	delete spec.crop;
	markLayoutChanged();
	commitLayoutHistory(state, 'Reset crop');
}

/** While cropping, a drag on the image pans it; a press anywhere else except the crop bar applies the crop. */
function onCropPointerDown(event: PointerEvent) {
	const session = cropEdit;
	const target = eventTargetElement(event);
	if (!session || !target || target.closest('#crop-bar')) return;
	if (!session.overlay.contains(target)) {
		endCropEdit(true);
		return;
	}
	event.preventDefault();
	event.stopPropagation();
	if (!event.isPrimary || event.button !== 0 || !project) return;
	const canvas = session.overlay.closest<HTMLElement>('.slide-canvas');
	const scale = (canvas?.getBoundingClientRect().width ?? 0) / project.width || 1;
	session.pan = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, view: session.view, scale };
	session.overlay.classList.add('is-panning');
	window.addEventListener('pointermove', onCropPointerMove);
	window.addEventListener('pointerup', onCropPointerUp);
	window.addEventListener('pointercancel', onCropPointerUp);
}

function onCropPointerMove(event: PointerEvent) {
	const session = cropEdit;
	const pan = session?.pan;
	if (!session || !pan || event.pointerId !== pan.pointerId) return;
	const { dx, dy } = toFrameAxes((event.clientX - pan.x) / pan.scale, (event.clientY - pan.y) / pan.scale, session.box.rotation);
	session.view = panCropView(pan.view, dx, dy, session.box, session.natural);
	renderCropEdit();
}

function onCropPointerUp(event: PointerEvent) {
	if (!cropEdit?.pan || event.pointerId !== cropEdit.pan.pointerId) return;
	cropEdit.pan = undefined;
	cropEdit.overlay.classList.remove('is-panning');
	window.removeEventListener('pointermove', onCropPointerMove);
	window.removeEventListener('pointerup', onCropPointerUp);
	window.removeEventListener('pointercancel', onCropPointerUp);
}

/** Keys while cropping: Enter applies, Esc cancels and the arrow keys move the image. */
function handleCropKey(event: KeyboardEvent) {
	const session = cropEdit;
	if (!session || event.isComposing) return;
	const target = event.target instanceof Element ? event.target : null;
	if (event.key === 'Escape') {
		event.preventDefault();
		endCropEdit(false);
		return;
	}
	if (event.key === 'Enter') {
		// A focused button in the crop bar handles Enter itself.
		if (target?.closest('button')) return;
		event.preventDefault();
		endCropEdit(true);
		return;
	}
	const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
	const arrow = arrows[event.key];
	if (arrow && target !== cropZoomInput) {
		event.preventDefault();
		const step = event.shiftKey ? 10 : 1;
		session.view = panCropView(session.view, arrow[0] * step, arrow[1] * step, session.box, session.natural);
		renderCropEdit();
		return;
	}
	// Other shortcuts wait until the crop is applied or cancelled.
	if (event.metaKey || event.ctrlKey) event.preventDefault();
}

function bindCropControls() {
	$('#crop-image').addEventListener('click', () => void beginCropEdit());
	$('#reset-crop').addEventListener('click', resetCrop);
	$('#crop-done').addEventListener('click', () => endCropEdit(true));
	$('#crop-cancel').addEventListener('click', () => endCropEdit(false));
	cropZoomInput.addEventListener('input', () => {
		if (!cropEdit) return;
		cropEdit.view = zoomCropView(cropEdit.view, cropZoomInput.valueAsNumber / 100, cropEdit.box, cropEdit.natural);
		renderCropEdit();
	});
}

function updateObjectFromInput(event: Event) {
	if (textEdit) return;
	const target = event.target as HTMLInputElement;
	if (!selectedObjectId || target.value === '' || !Number.isFinite(Number(target.value)) || isLocked(selectedMovableId())) return;
	const value = Number(target.value);
	const spec = objectLayout();
	const selected = selectedElement()!;
	const initialPosition = () => selected.dataset.markdownPlacement ? { x: 0, y: 0 } : measureElement(selected);
	switch (target.id) {
		case 'position-x': spec.position = { x: value, y: (spec.position ?? initialPosition()).y }; break;
		case 'position-y': spec.position = { x: (spec.position ?? initialPosition()).x, y: value }; break;
		case 'size-width': spec.size = { ...(spec.size || { width: measureElement(selectedElement()!).width, height: measureElement(selectedElement()!).height }), width: Math.max(1, value) }; break;
		case 'size-height': spec.size = { ...(spec.size || { width: measureElement(selectedElement()!).width, height: measureElement(selectedElement()!).height }), height: Math.max(1, value) }; break;
		case 'rotation': spec.rotation = value; break;
	}
	markLayoutChanged();
}

async function insertEditorSlide(mode: 'add' | 'duplicate') {
	const state = currentState();
	if (!project || slideMutation || (mode === 'duplicate' && !state)) return;
	if (textEdit) {
		finishTextEditThen(() => void insertEditorSlide(mode));
		return;
	}
	slideMutation = true;
	updateSlideActions();
	const failure = mode === 'duplicate' ? 'Could not duplicate slide.' : 'Could not add slide.';
	try {
		await Promise.all([...slideStates.values()].map((slide) => slide.saving ? slide.savePromise : undefined));
		if (mode === 'duplicate' && state?.dirty) {
			await saveLayout(state);
			if (state.dirty) throw new Error(state.lastError || failure);
		}
		const duplicate = mode === 'duplicate' && state;
		const response = await fetch(api(duplicate ? 'api/duplicate' : 'api/slides'), {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(duplicate
				? { id: duplicate.slide.id, revision: duplicate.revision }
				: { afterId: state?.slide.id }),
		});
		const body = await response.json();
		if (response.status === 409) await refreshProject();
		if (!response.ok || body.error) throw new Error(body.error || failure);
		installProject(body.project as Project);
		const newId = String(body.id || '');
		if (!slideStates.has(newId)) throw new Error(failure);
		currentId = newId;
		selectedObjectId = '';
		updateSlideChrome();
		await renderActiveSlide();
		const created = slideStates.get(newId);
		const index = project?.slides.findIndex((slide) => slide.id === newId) ?? -1;
		if (created && index >= 0) {
			pushHistory({ kind: 'slide-insert', label: duplicate ? 'Duplicate slide' : 'Add slide', slideId: newId, record: slideRecord(created), index });
		}
		showToast(duplicate ? 'Slide duplicated' : 'Slide added');
	} catch (error) {
		showToast(error instanceof Error ? error.message : failure);
	} finally {
		slideMutation = false;
		updateSlideActions();
	}
}

type ObjectRequest = {
	kind?: 'text' | 'rectangle' | 'ellipse' | 'image' | 'line' | 'arrow' | 'list';
	asset?: string;
	alt?: string;
	layout?: LayoutObject;
};
/** Copied objects in source order, as read from GET /api/objects?objectIds=…. */
type CopiedObject = { snippet: string; layout?: LayoutObject };
type ObjectClipboard = { slideId: string; objects: CopiedObject[] };

const imageInput = $<HTMLInputElement>('#image-input');
const toolButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-insert]')];
let objectClipboard: ObjectClipboard | undefined;
let insertCount = 0;

/** Wait for queued layout saves so a source edit starts from the latest revision. */
async function settleSlide(state: SlideState): Promise<void> {
	if (state.conflict) throw new Error('Resolve the external change on this slide first.');
	window.clearTimeout(state.saveTimer);
	if (state.saving) await state.savePromise;
	if (state.dirty) await saveLayout(state);
	if (state.conflict) throw new Error('Resolve the external change on this slide first.');
	if (state.dirty || state.lastError) throw new Error(state.lastError || 'Could not save the slide layout.');
}

/**
 * Run a request that changes a slide's source, then show the returned project.
 * The request receives the slide's current revision.
 */
async function mutateSlideSource<T extends object = object>(
	failure: string,
	request: (state: SlideState) => Promise<Response>,
	historyLabel?: string,
): Promise<(T & { project: Project }) | undefined> {
	const state = currentState();
	if (!state || !project || slideMutation) return undefined;
	slideMutation = true;
	updateSlideActions();
	try {
		commitLayoutHistory(state);
		await Promise.all([...slideStates.values()].map((slide) => slide.saving ? slide.savePromise : undefined));
		await settleSlide(state);
		const before = slideSnapshot(state.slide, state.draft);
		const beforeRevision = state.revision;
		const response = await request(state);
		const body = await response.json().catch(() => ({})) as T & { project?: Project; error?: string };
		if (response.status === 409) {
			slideMutation = false;
			await refreshProject();
		}
		if (!response.ok || body.error) throw new Error(body.error || failure);
		const nextProject = (body.project ?? body) as Project;
		installProject(nextProject);
		const updated = slideStates.get(state.slide.id);
		if (historyLabel && updated && updated.revision !== beforeRevision) {
			pushHistory({
				kind: 'source', label: historyLabel, slideId: state.slide.id,
				before, after: slideSnapshot(updated.slide), beforeRevision, afterRevision: updated.revision,
			});
		}
		if (currentId === state.slide.id) await renderActiveSlide();
		return { ...body, project: nextProject };
	} catch (error) {
		showToast(error instanceof Error ? error.message : failure);
		return undefined;
	} finally {
		slideMutation = false;
		updateSlideActions();
	}
}

function jsonRequest(path: string, method: string, body: unknown) {
	return fetch(api(path), { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

function defaultObjectLayout(kind: ObjectRequest['kind']): LayoutObject {
	const width = project?.width ?? 1920;
	const height = project?.height ?? 1080;
	if (kind === 'line' || kind === 'arrow') {
		// A horizontal line a quarter of the slide long, with a stroke of 4px on a 1920px slide.
		const stroke = Math.max(2, Math.round(width / 480));
		const size = { width: Math.round(width / 4), height: lineBoxHeight(stroke) };
		const offset = (insertCount++ % 6) * Math.round(width / 64);
		return {
			position: { x: Math.round((width - size.width) / 2) + offset, y: Math.round((height - size.height) / 2) + offset },
			size,
			style: { color: '#36597d', [LINE_WIDTH_PROPERTY]: stroke },
		};
	}
	const size = kind === 'text' ? { width: Math.round(width * 0.45), height: Math.round(height * 0.12) }
		: { width: Math.round(width * 0.28), height: Math.round(height * 0.3) };
	const offset = (insertCount++ % 6) * Math.round(width / 64);
	const layout: LayoutObject = {
		position: { x: Math.round((width - size.width) / 2) + offset, y: Math.round((height - size.height) / 2) + offset },
		size,
	};
	if (kind === 'text') layout.style = { fontSize: Math.round(height / 18) };
	else if (kind === 'rectangle' || kind === 'ellipse') layout.style = { background: '#dce8f5', borderColor: '#36597d' };
	return layout;
}

async function insertObject(request: ObjectRequest, options: { editText?: boolean } = {}) {
	if (textEdit) {
		finishTextEditThen(() => void insertObject(request, options));
		return;
	}
	const result = await mutateSlideSource<{ objectId?: string }>('Could not add the object.', (state) =>
		jsonRequest('api/objects', 'POST', { id: state.slide.id, revision: state.revision, ...request }), 'Add object');
	if (!result) return;
	if (result.objectId) {
		selectCanvasObject(result.objectId);
		bringSelectedObjectIntoView();
		const object = selectedElement();
		if (options.editText && object?.matches(textObjectSelector)) await openTextEditor(object, { selectAll: true });
	}
	showToast('Object added');
}

function insertStandardObject(kind: Exclude<ObjectRequest['kind'], 'image' | undefined>) {
	// A list is a Markdown block in document flow, so it has no layout entry.
	if (kind === 'list') void insertObject({ kind }, { editText: true });
	else void insertObject({ kind, layout: defaultObjectLayout(kind) }, { editText: kind === 'text' });
}

function readFileAsBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
		reader.onerror = () => reject(reader.error ?? new Error('Could not read the image.'));
		reader.readAsDataURL(file);
	});
}

function imageDimensions(file: File): Promise<{ width: number; height: number }> {
	return new Promise((resolve) => {
		const url = URL.createObjectURL(file);
		const image = new window.Image();
		image.onload = () => {
			resolve({ width: image.naturalWidth || 640, height: image.naturalHeight || 360 });
			URL.revokeObjectURL(url);
		};
		image.onerror = () => {
			resolve({ width: 640, height: 360 });
			URL.revokeObjectURL(url);
		};
		image.src = url;
	});
}

/** Upload an image into the project and place it, centered on `point` when given. */
async function insertImageFile(file: File, point?: { x: number; y: number }) {
	if (!project || !currentState()) return;
	if (!file.type.startsWith('image/')) {
		showToast('Choose an image file.');
		return;
	}
	try {
		const [data, natural] = await Promise.all([readFileAsBase64(file), imageDimensions(file)]);
		const response = await jsonRequest('api/assets', 'POST', { name: file.name || 'image.png', data });
		const body = await response.json() as { path?: string; error?: string };
		if (!response.ok || !body.path) throw new Error(body.error || 'Could not store the image.');
		const scale = Math.min(1, (project.width * 0.5) / natural.width, (project.height * 0.6) / natural.height);
		const size = { width: Math.max(1, Math.round(natural.width * scale)), height: Math.max(1, Math.round(natural.height * scale)) };
		const center = point ?? { x: project.width / 2, y: project.height / 2 };
		const layout: LayoutObject = {
			position: { x: Math.round(center.x - size.width / 2), y: Math.round(center.y - size.height / 2) },
			size,
		};
		const alt = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
		await insertObject({ kind: 'image', asset: body.path, alt, layout });
	} catch (error) {
		showToast(error instanceof Error ? error.message : 'Could not add the image.');
	}
}

/** The movable object that contains the selection, such as the table around a cell. */
function selectedMovableId(): string | undefined {
	return selectedElement()?.closest<HTMLElement>('[data-object-id]')?.dataset.objectId;
}

async function deleteSelectedObject() {
	if (textEdit) return;
	// Locked objects stay; the rest of the selection is deleted.
	const objectIds = selectionIds().filter((id) => !isLocked(id));
	if (!objectIds.length) {
		if (selectionIds().length) showToast('Unlock the object to delete it.');
		return;
	}
	if (await deleteObjects(objectIds, 'Delete')) {
		showToast(objectIds.length > 1 ? `${objectIds.length} objects deleted` : 'Object deleted');
	}
}

/** Remove objects from the current slide as one undo step labelled `label`. */
async function deleteObjects(objectIds: string[], label: string): Promise<boolean> {
	const result = await mutateSlideSource('Could not delete the object.', (state) =>
		jsonRequest('api/objects', 'DELETE', { id: state.slide.id, revision: state.revision, objectIds }), label);
	if (!result) return false;
	selectCanvasObject('');
	return true;
}

/**
 * Copy objects of the current slide, by default the whole selection, to the
 * editor clipboard in source order. The system clipboard gets their source,
 * separated by blank lines.
 */
async function copySelectedObjects(objectIds = selectionIds()): Promise<boolean> {
	const state = currentState();
	if (!objectIds.length || !state) return false;
	try {
		if (state.dirty || state.saving) await settleSlide(state);
		const query = new URLSearchParams([['id', state.slide.id], ...objectIds.map((id) => ['objectIds', id])]);
		const response = await fetch(`${api('api/objects')}?${query}`, { cache: 'no-store' });
		const body = await response.json() as { objects?: CopiedObject[]; error?: string };
		if (!response.ok || !Array.isArray(body.objects) || !body.objects.length) throw new Error(body.error || 'Could not copy the objects.');
		const objects = body.objects.map(({ snippet, layout }) => ({ snippet, ...(layout ? { layout } : {}) }));
		objectClipboard = { slideId: state.slide.id, objects };
		void navigator.clipboard?.writeText(objects.map((object) => object.snippet).join('\n\n')).catch(() => undefined);
		return true;
	} catch (error) {
		showToast(error instanceof Error ? error.message : 'Could not copy the objects.');
		return false;
	}
}

/**
 * Paste the clipboard as one undo step and select the pasted objects. On the
 * slide they were copied from, every copy moves by the same step, so the
 * copies keep their relative positions and repeated pastes cascade.
 */
async function pasteObjects() {
	const clipboard = objectClipboard;
	if (!clipboard || !currentState()) return;
	if (textEdit) {
		finishTextEditThen(() => void pasteObjects());
		return;
	}
	const objects = clone(clipboard.objects);
	if (clipboard.slideId === currentId) {
		const step = Math.round((project?.width ?? 1920) / 64);
		for (const { layout } of objects) {
			if (layout?.position) layout.position = { x: layout.position.x + step, y: layout.position.y + step };
		}
		clipboard.objects = clone(objects);
	}
	const result = await mutateSlideSource<{ objectIds?: string[] }>('Could not paste the objects.', (state) =>
		jsonRequest('api/objects', 'POST', { id: state.slide.id, revision: state.revision, objects }), 'Paste');
	if (!result) return;
	const pasted = result.objectIds ?? [];
	const selectable = pasted.filter((id) => movableById(id));
	if (selectable.length) {
		selectObjects(selectable);
		bringSelectedObjectIntoView();
	}
	showToast(pasted.length > 1 ? `${pasted.length} objects pasted` : 'Pasted');
}

/** Copy the unlocked objects of the selection and delete them; locked objects stay. */
async function cutSelectedObjects() {
	if (textEdit) return;
	const selected = selectionIds();
	const objectIds = selected.filter((id) => !isLocked(id));
	if (!objectIds.length) {
		if (selected.length) showToast('Unlock the object to cut it.');
		return;
	}
	if (!(await copySelectedObjects(objectIds))) return;
	if (await deleteObjects(objectIds, 'Cut')) showToast(objectIds.length > 1 ? `${objectIds.length} objects cut` : 'Cut');
}

async function duplicateSelectedObjects() {
	if (await copySelectedObjects()) await pasteObjects();
}

type SlideSnapshot = { source: string; layout: Layout; format?: 'md' | 'mdx' };
type SlideRecord = {
	id: string; title: string; transition?: Transition; source: string; format?: 'md' | 'mdx'; layout: Layout;
	slideLayout?: string; section?: string; background?: string; hide?: MasterElement[]; show?: MasterElement[]; skip?: boolean;
};
type HistoryEntry =
	| { kind: 'layout'; label: string; slideId: string; before: Layout; after: Layout }
	| { kind: 'slide-insert' | 'slide-delete'; label: string; slideId: string; record: SlideRecord; index: number }
	| { kind: 'slide-move'; label: string; slideId: string; from: number; to: number }
	| { kind: 'slide-settings'; label: string; slideId: string; before: SlideSettingsPatch; after: SlideSettingsPatch }
	| { kind: 'presentation'; label: string; slideId: string; before: PresentationPatch; after: PresentationPatch }
	/** Exact file contents before and after a slide size change; see restoreCanvasSnapshot. */
	| { kind: 'canvas'; label: string; slideId: string; before: CanvasSnapshot; after: CanvasSnapshot }
	| {
		kind: 'source'; label: string; slideId: string;
		before: SlideSnapshot; after: SlideSnapshot; beforeRevision: string; afterRevision: string;
	};

const undoStack: HistoryEntry[] = [];
const redoStack: HistoryEntry[] = [];
const undoButton = $<HTMLButtonElement>('#undo-button');
const redoButton = $<HTMLButtonElement>('#redo-button');
let historyBusy = false;

function slideSnapshot(slide: Slide, layout: Layout = slide.layout): SlideSnapshot {
	return { source: slide.source, layout: clone(layout), ...(slide.format ? { format: slide.format } : {}) };
}

/** JSON with sorted keys, so two layouts compare by content. */
function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	if (value && typeof value === 'object') {
		return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(',')}}`;
	}
	return JSON.stringify(value);
}

function sameLayout(left: Layout, right: Layout) {
	const objects = (layout: Layout) => Object.fromEntries(Object.entries(layout.objects).filter(([, spec]) => Object.keys(spec).length));
	return canonicalJson(objects(left)) === canonicalJson(objects(right));
}

function updateHistoryButtons() {
	const busy = historyBusy || slideMutation;
	undoButton.disabled = busy || !undoStack.length;
	redoButton.disabled = busy || !redoStack.length;
	undoButton.title = undoStack.length ? `Undo ${undoStack.at(-1)!.label} (${shortcutModifier}Z)` : 'Undo';
	redoButton.title = redoStack.length ? `Redo ${redoStack.at(-1)!.label} (${shortcutModifier}⇧Z)` : 'Redo';
}

function pushHistory(entry: HistoryEntry) {
	undoStack.push(entry);
	if (undoStack.length > 200) undoStack.shift();
	redoStack.length = 0;
	updateHistoryButtons();
}

/** Forget the steps of a slide that changed outside the editor. */
function dropHistory(slideId: string) {
	for (const stack of [undoStack, redoStack]) {
		for (let index = stack.length - 1; index >= 0; index--) if (stack[index].slideId === slideId) stack.splice(index, 1);
	}
	updateHistoryButtons();
}

function scheduleLayoutHistory(state: SlideState) {
	window.clearTimeout(state.historyTimer);
	state.historyTimer = window.setTimeout(() => commitLayoutHistory(state), 600);
}

/** Record the layout changes made since the last step as one undo step. */
function commitLayoutHistory(state: SlideState, label = 'Change layout') {
	window.clearTimeout(state.historyTimer);
	if (drag?.slide === state || slideStates.get(state.slide.id) !== state) return;
	if (sameLayout(state.historyBase, state.draft)) return;
	pushHistory({ kind: 'layout', label, slideId: state.slide.id, before: state.historyBase, after: clone(state.draft) });
	state.historyBase = clone(state.draft);
}

async function stepHistory(direction: 'undo' | 'redo') {
	if (historyBusy || slideMutation || drag || textEdit || cropEdit) return;
	for (const state of slideStates.values()) commitLayoutHistory(state);
	const entry = (direction === 'undo' ? undoStack : redoStack).pop();
	if (!entry) return;
	historyBusy = true;
	updateHistoryButtons();
	try {
		if (await applyHistory(entry, direction)) {
			(direction === 'undo' ? redoStack : undoStack).push(entry);
			showToast(`${direction === 'undo' ? 'Undo' : 'Redo'} ${entry.label.toLowerCase()}`);
		}
	} finally {
		historyBusy = false;
		updateHistoryButtons();
	}
}

async function applyHistory(entry: HistoryEntry, direction: 'undo' | 'redo'): Promise<boolean> {
	if (entry.kind === 'canvas') return restoreCanvasSnapshot(entry, direction);
	if (entry.kind === 'presentation') {
		const [from, to] = direction === 'undo' ? [entry.after, entry.before] : [entry.before, entry.after];
		if (!project || canonicalJson(presentationPatchOf(project, from)) !== canonicalJson(from)) {
			showToast('The presentation settings changed since then.');
			return false;
		}
		return savePresentationSettings(to, entry.label, false);
	}
	if (entry.kind === 'slide-settings') {
		const [from, to] = direction === 'undo' ? [entry.after, entry.before] : [entry.before, entry.after];
		const state = slideStates.get(entry.slideId);
		if (!state || canonicalJson(slideSettingsPatchOf(state.slide, from)) !== canonicalJson(from)) {
			showToast('That slide changed since then.');
			return false;
		}
		if (currentId !== entry.slideId) await selectSlide(entry.slideId);
		return saveSlideSettings(to, entry.label, false);
	}
	if (entry.kind === 'slide-move') {
		const [from, to] = direction === 'undo' ? [entry.to, entry.from] : [entry.from, entry.to];
		if (project?.slides.findIndex((slide) => slide.id === entry.slideId) !== from) {
			showToast('The slide order changed since then.');
			return false;
		}
		return moveSlideTo(entry.slideId, to, false);
	}
	if (entry.kind === 'slide-insert' || entry.kind === 'slide-delete') {
		const remove = (entry.kind === 'slide-delete') === (direction === 'redo');
		if (!remove) return restoreDeletedSlide(entry.record, entry.index);
		const state = slideStates.get(entry.slideId);
		if (!state || state.slide.source !== entry.record.source || !sameLayout(state.draft, entry.record.layout)) {
			showToast('That slide changed since then.');
			return false;
		}
		return deleteSlideById(entry.slideId, false);
	}
	if (!slideStates.has(entry.slideId)) {
		showToast('That slide no longer exists.');
		return false;
	}
	if (currentId !== entry.slideId) await selectSlide(entry.slideId);
	const state = slideStates.get(entry.slideId);
	if (!state || currentId !== entry.slideId) return false;
	if (state.conflict) {
		showToast('Resolve the external change on this slide first.');
		return false;
	}
	if (entry.kind === 'layout') {
		const [from, to] = direction === 'undo' ? [entry.after, entry.before] : [entry.before, entry.after];
		if (!sameLayout(state.draft, from)) {
			showToast('The layout changed since then.');
			return false;
		}
		state.draft = clone(to);
		state.historyBase = clone(to);
		state.dirty = true;
		state.epoch += 1;
		state.lastError = undefined;
		applyLayoutToCanvas();
		updateSelectionInspector();
		updateSaveStatus(state);
		scheduleLayoutSave(state);
		return true;
	}
	if (entry.kind !== 'source') return false;
	const target = direction === 'undo' ? entry.before : entry.after;
	const expected = direction === 'undo' ? entry.afterRevision : entry.beforeRevision;
	const result = await mutateSlideSource(`Could not ${direction}.`, async (current) => {
		if (current.revision !== expected) throw new Error('This slide changed since then.');
		return jsonRequest('api/slide-content', 'PUT', {
			id: current.slide.id, revision: current.revision, source: target.source, layout: target.layout,
			...(target.format ? { format: target.format } : {}),
		});
	});
	const revision = slideStates.get(entry.slideId)?.revision;
	if (!result || !revision) return false;
	if (direction === 'undo') entry.beforeRevision = revision;
	else entry.afterRevision = revision;
	if (selectedObjectId && !selectedElement()) selectCanvasObject('');
	return true;
}

function slideRecord(state: SlideState): SlideRecord {
	const { slide } = state;
	return {
		id: slide.id,
		title: slide.title,
		...(slide.transition ? { transition: slide.transition } : {}),
		source: slide.source,
		...(slide.format ? { format: slide.format } : {}),
		layout: clone(state.draft),
		...(slide.slideLayout ? { slideLayout: slide.slideLayout } : {}),
		...(slide.section ? { section: slide.section } : {}),
		...(slide.background ? { background: slide.background } : {}),
		...(slide.hide?.length ? { hide: [...slide.hide] } : {}),
		...(slide.show?.length ? { show: [...slide.show] } : {}),
		...(slide.skip ? { skip: true } : {}),
	};
}

/** Run a request that changes the slide list and show the returned project. */
async function mutateSlideList(failure: string, request: () => Promise<Response>, settle: SlideState[] = []) {
	if (!project || slideMutation) return undefined;
	if (textEdit) throw new Error('Finish editing text first.');
	slideMutation = true;
	updateSlideActions();
	try {
		for (const state of slideStates.values()) commitLayoutHistory(state);
		await Promise.all([...slideStates.values()].map((slide) => slide.saving ? slide.savePromise : undefined));
		for (const state of settle) await settleSlide(state);
		const response = await request();
		const body = await response.json().catch(() => ({})) as { project?: Project; error?: string };
		if (response.status === 409) {
			slideMutation = false;
			await refreshProject();
		}
		if (!response.ok || body.error) throw new Error(body.error || failure);
		const nextProject = (body.project ?? body) as Project;
		installProject(nextProject);
		return nextProject;
	} catch (error) {
		showToast(error instanceof Error ? error.message : failure);
		return undefined;
	} finally {
		slideMutation = false;
		updateSlideActions();
	}
}

async function deleteSlideById(slideId: string, record = true): Promise<boolean> {
	const state = slideStates.get(slideId);
	if (!state || !project) return false;
	const index = project.slides.findIndex((slide) => slide.id === slideId);
	const neighbor = project.slides[index + 1]?.id ?? project.slides[index - 1]?.id ?? '';
	const wasCurrent = currentId === slideId;
	let snapshot: SlideRecord | undefined;
	const result = await mutateSlideList('Could not delete the slide.', () => {
		snapshot = slideRecord(state);
		return jsonRequest('api/slides', 'DELETE', { id: slideId, revision: state.revision });
	}, [state]);
	if (!result || !snapshot) return false;
	if (wasCurrent || !slideStates.has(currentId)) currentId = slideStates.has(neighbor) ? neighbor : result.slides[0]?.id ?? '';
	selectedObjectId = '';
	updateSlideChrome();
	updateSelectionInspector();
	await renderActiveSlide();
	if (record) {
		pushHistory({ kind: 'slide-delete', label: 'Delete slide', slideId, record: snapshot, index });
		showToast('Slide deleted');
	}
	return true;
}

async function restoreDeletedSlide(record: SlideRecord, index: number): Promise<boolean> {
	const result = await mutateSlideList('Could not restore the slide.', () =>
		jsonRequest('api/slides', 'POST', { restore: { index, slide: record } }));
	if (!result || !slideStates.has(record.id)) return false;
	currentId = record.id;
	selectedObjectId = '';
	updateSlideChrome();
	await renderActiveSlide();
	return true;
}

async function moveSlideTo(slideId: string, toIndex: number, record = true): Promise<boolean> {
	if (!project) return false;
	const from = project.slides.findIndex((slide) => slide.id === slideId);
	const to = Math.max(0, Math.min(toIndex, project.slides.length - 1));
	if (from < 0 || from === to) return false;
	const currentRevision = currentState()?.revision;
	const result = await mutateSlideList('Could not move the slide.', () =>
		jsonRequest('api/slides', 'PATCH', { id: slideId, toIndex: to }), [...slideStates.values()].filter((state) => state.dirty));
	if (!result) return false;
	if (record) pushHistory({ kind: 'slide-move', label: 'Move slide', slideId, from, to });
	updateSlideChrome();
	if (currentState()?.revision !== currentRevision) await renderActiveSlide();
	return true;
}

function moveSlideBy(slideId: string, step: -1 | 1): Promise<boolean> {
	const index = project?.slides.findIndex((slide) => slide.id === slideId) ?? -1;
	return index >= 0 ? moveSlideTo(slideId, index + step) : Promise.resolve(false);
}

let slideCommandQueue: Promise<unknown> = Promise.resolve();

/**
 * Run keyboard slide commands in order. A command that arrives while another
 * slide change is still saving waits for it instead of being dropped.
 */
function queueSlideCommand(command: () => Promise<unknown> | unknown) {
	slideCommandQueue = slideCommandQueue.then(async () => {
		for (let waited = 0; (slideMutation || textEdit) && waited < 15_000; waited += 50) {
			await new Promise((resolve) => window.setTimeout(resolve, 50));
		}
		await command();
	}).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Slide and presentation design: layout, section, background, master, theme

type SlideSettingsPatch = { [Key in keyof SlideSettings]?: SlideSettings[Key] | null };
type PresentationPatch = { theme?: ThemeSettings | null; master?: MasterSettings | null };

const PRESENTATION_HISTORY = '__presentation__';
const MASTER_ELEMENTS: MasterElement[] = ['header', 'footer', 'pageNumber', 'logo'];
const THEME_FONTS: [string, string][] = [
	['ui-sans-serif, system-ui, sans-serif', 'Sans serif'],
	["Georgia, 'Times New Roman', serif", 'Serif'],
	["ui-rounded, 'Hiragino Maru Gothic ProN', system-ui, sans-serif", 'Rounded'],
	['ui-monospace, SFMono-Regular, Menlo, monospace', 'Monospace'],
];
const slideLayoutSelect = $<HTMLSelectElement>('#slide-layout');
const slideSectionInput = $<HTMLInputElement>('#slide-section');
const slideBackgroundInput = $<HTMLInputElement>('#slide-background');
const slideSkipButton = $<HTMLButtonElement>('#slide-skip');
const themePresetSelect = $<HTMLSelectElement>('#theme-preset');
const themeFontSizeInput = $<HTMLInputElement>('#theme-font-size');
const canvasPresetSelect = $<HTMLSelectElement>('#canvas-preset');
const canvasWidthInput = $<HTMLInputElement>('#canvas-width');
const canvasHeightInput = $<HTMLInputElement>('#canvas-height');
const applyCanvasButton = $<HTMLButtonElement>('#apply-canvas-size');
const CANVAS_POLICY_HINTS: Record<CanvasPolicy, string> = {
	scale: 'Objects, text sizes and the base font size scale to fit the new size; objects are centered.',
	keep: 'Objects keep their coordinates and sizes, measured from the top left corner.',
};
/** The size typed or picked in the Inspector but not applied yet. */
let canvasDraft: { width: number; height: number } | undefined;
let canvasPolicy: CanvasPolicy = 'scale';
const logoInput = $<HTMLInputElement>('#logo-input');
let designSaving = false;

function slideSettingsPatchOf(slide: Slide, keys: SlideSettingsPatch): SlideSettingsPatch {
	const current: SlideSettingsPatch = {
		transition: slide.transition ?? null,
		layout: slide.slideLayout ?? null,
		section: slide.section ?? null,
		background: slide.background ?? null,
		hide: slide.hide?.length ? slide.hide : null,
		show: slide.show?.length ? slide.show : null,
		skip: slide.skip ? true : null,
	};
	return Object.fromEntries(Object.keys(keys).map((key) => [key, current[key as keyof SlideSettingsPatch] ?? null]));
}

function presentationPatchOf(source: Project, keys: PresentationPatch): PresentationPatch {
	const value = (object: object | undefined) => object && Object.keys(object).length ? clone(object) : null;
	return Object.fromEntries(Object.keys(keys).map((key) => [key, value(key === 'theme' ? source.theme : source.master)]));
}

function layoutHides(layout?: string): MasterElement[] {
	return slideLayouts.find((candidate) => candidate.id === (layout ?? 'default'))?.hide ?? [];
}

function masterConfigured(element: MasterElement): boolean {
	const value = project?.master?.[element === 'logo' ? 'logo' : element];
	return typeof value === 'string' && value.trim() !== '';
}

function masterHidden(slide: Slide, element: MasterElement): boolean {
	if (slide.show?.includes(element)) return false;
	return layoutHides(slide.slideLayout).includes(element) || Boolean(slide.hide?.includes(element));
}

function fillSelect(select: HTMLSelectElement, options: [string, string][]) {
	select.replaceChildren(...options.map(([value, label]) => {
		const option = document.createElement('option');
		option.value = value;
		option.textContent = label;
		return option;
	}));
}

/** Select `value`, adding an option for a value written by hand in the source. */
function selectValue(select: HTMLSelectElement, value: string) {
	select.querySelector('option[data-custom]')?.remove();
	if (![...select.options].some((option) => option.value === value)) {
		const option = document.createElement('option');
		option.dataset.custom = 'true';
		option.value = value;
		option.textContent = value.split(',')[0].replace(/['"]/g, '');
		select.append(option);
	}
	select.value = value;
}

function setColorField(input: HTMLInputElement, value: string, label = value) {
	if (document.activeElement !== input) input.value = colorToHex(value) ?? '#000000';
	const output = input.parentElement?.querySelector('output');
	if (output) output.textContent = label;
}

function updateDesignInspector() {
	const slide = currentSlide();
	const busy = !project || designSaving || slideMutation || Boolean(currentState()?.conflict);
	for (const control of document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(
		'#slide-design input, #slide-design select, #slide-design button, #presentation-design input, #presentation-design select, #presentation-design button')) {
		control.disabled = busy || (control.closest('#slide-design') !== null && !slide);
	}
	if (!project) return;
	const theme = resolveTheme(project.theme);
	if (slide) {
		selectValue(slideLayoutSelect, slide.slideLayout ?? 'default');
		if (document.activeElement !== slideSectionInput) slideSectionInput.value = slide.section ?? '';
		setColorField(slideBackgroundInput, slide.background ?? theme.background, slide.background ?? 'Theme');
		let configured = 0;
		for (const button of document.querySelectorAll<HTMLButtonElement>('[data-master-toggle]')) {
			const element = button.dataset.masterToggle as MasterElement;
			const available = masterConfigured(element);
			if (available) configured++;
			setPressed(button, available && !masterHidden(slide, element));
			button.disabled ||= !available;
			button.title = available ? '' : 'Set this element under Presentation first';
		}
		$('#master-toggle-hint').hidden = configured > 0;
		setPressed(slideSkipButton, Boolean(slide.skip));
	}
	selectValue(themePresetSelect, project.theme?.preset ?? 'default');
	for (const input of document.querySelectorAll<HTMLInputElement>('[data-theme-field]')) {
		const field = input.dataset.themeField as 'background' | 'foreground' | 'accent';
		setColorField(input, theme[field]);
	}
	for (const select of document.querySelectorAll<HTMLSelectElement>('[data-theme-font]')) {
		const field = select.dataset.themeFont as 'fontFamily' | 'headingFontFamily';
		if (document.activeElement !== select) selectValue(select, project.theme?.[field] ?? '');
	}
	if (document.activeElement !== themeFontSizeInput) themeFontSizeInput.value = String(theme.fontSize);
	for (const input of document.querySelectorAll<HTMLInputElement>('[data-master-field]')) {
		const field = input.dataset.masterField as keyof MasterSettings;
		if (document.activeElement !== input) input.value = project.master?.[field] ?? '';
	}
	$('#master-logo-value').textContent = project.master?.logo ?? 'None';
	updateCanvasControls();
	updateCommandBars();
}

function canvasDraftSize() {
	return canvasDraft ?? { width: project?.width ?? 1920, height: project?.height ?? 1080 };
}

function updateCanvasControls() {
	if (!project) return;
	const size = canvasDraftSize();
	$('#canvas-size-current').textContent = `${aspectRatioLabel(project.width, project.height)} · ${project.width} × ${project.height}`;
	canvasPresetSelect.value = canvasPresets.find((preset) => preset.width === size.width && preset.height === size.height)?.id ?? 'custom';
	for (const [input, value] of [[canvasWidthInput, size.width], [canvasHeightInput, size.height]] as const) {
		if (document.activeElement !== input) input.value = Number.isFinite(value) ? String(value) : '';
	}
	for (const button of document.querySelectorAll<HTMLButtonElement>('[data-canvas-policy]')) {
		setPressed(button, button.dataset.canvasPolicy === canvasPolicy);
	}
	$('#canvas-policy-hint').textContent = CANVAS_POLICY_HINTS[canvasPolicy];
	const valid = isCanvasDimension(size.width) && isCanvasDimension(size.height);
	applyCanvasButton.disabled ||= !valid || (size.width === project.width && size.height === project.height);
	applyCanvasButton.title = valid ? '' : 'Use whole numbers from 320 to 7680';
}

/** Change the slide size and convert the layouts; one undo step restores every file. */
async function changeCanvasSize(width: number, height: number, policy: CanvasPolicy): Promise<boolean> {
	if (!project || designSaving) return false;
	if (width === project.width && height === project.height) return true;
	designSaving = true;
	updateDesignInspector();
	try {
		const settingsRevision = project.settingsRevision;
		let snapshots: { before?: CanvasSnapshot; after?: CanvasSnapshot } = {};
		const result = await mutateSlideList('Could not change the slide size.', async () => {
			const response = await jsonRequest('api/canvas', 'PUT', { settingsRevision, width, height, policy });
			if (response.ok) snapshots = await response.clone().json() as typeof snapshots;
			return response;
		}, [...slideStates.values()].filter((state) => state.dirty));
		if (!result || !snapshots.before || !snapshots.after) return false;
		if (snapshots.before.revision !== snapshots.after.revision) {
			pushHistory({ kind: 'canvas', label: 'Change slide size', slideId: PRESENTATION_HISTORY, before: snapshots.before, after: snapshots.after });
		}
		canvasDraft = undefined;
		await renderActiveSlide();
		return true;
	} finally {
		designSaving = false;
		updateDesignInspector();
	}
}

/** Put back the files of one side of a slide size step, if the other side is still on disk. */
async function restoreCanvasSnapshot(entry: Extract<HistoryEntry, { kind: 'canvas' }>, direction: 'undo' | 'redo'): Promise<boolean> {
	const [from, to] = direction === 'undo' ? [entry.after, entry.before] : [entry.before, entry.after];
	if (!project || designSaving) return false;
	designSaving = true;
	updateDesignInspector();
	try {
		let restored: CanvasSnapshot | undefined;
		const result = await mutateSlideList(`Could not ${direction} the slide size.`, async () => {
			const response = await jsonRequest('api/canvas', 'PUT', { expect: from.revision, restore: to });
			if (response.ok) restored = (await response.clone().json() as { snapshot: CanvasSnapshot }).snapshot;
			return response;
		}, [...slideStates.values()].filter((state) => state.dirty));
		if (!result || !restored) return false;
		if (direction === 'undo') entry.before = restored;
		else entry.after = restored;
		canvasDraft = undefined;
		await renderActiveSlide();
		return true;
	} finally {
		designSaving = false;
		updateDesignInspector();
	}
}

function setCanvasDraftFromInputs() {
	canvasDraft = { width: canvasWidthInput.valueAsNumber, height: canvasHeightInput.valueAsNumber };
	updateDesignInspector();
}

function applyCanvasDraft() {
	const { width, height } = canvasDraftSize();
	if (!isCanvasDimension(width) || !isCanvasDimension(height)) {
		showToast('Use whole numbers from 320 to 7680 for the slide size.');
		return;
	}
	void changeCanvasSize(width, height, canvasPolicy).then((changed) => {
		if (changed) showToast(`Slide size ${width} × ${height}`);
	});
}

function bindCanvasControls() {
	fillSelect(canvasPresetSelect, [
		...canvasPresets.map((preset): [string, string] => [preset.id, `${preset.label} · ${preset.width} × ${preset.height}`]),
		['custom', 'Custom'],
	]);
	canvasPresetSelect.addEventListener('change', () => {
		const preset = canvasPresets.find((candidate) => candidate.id === canvasPresetSelect.value);
		if (preset) {
			canvasDraft = { width: preset.width, height: preset.height };
			updateDesignInspector();
		} else {
			// Custom keeps the current numbers until they are edited.
			canvasDraft = canvasDraftSize();
			updateDesignInspector();
			canvasPresetSelect.value = 'custom';
			canvasWidthInput.focus();
			canvasWidthInput.select();
		}
	});
	for (const input of [canvasWidthInput, canvasHeightInput]) {
		input.addEventListener('input', setCanvasDraftFromInputs);
		input.addEventListener('keydown', (event) => {
			if (event.key !== 'Enter') return;
			event.preventDefault();
			setCanvasDraftFromInputs();
			if (!applyCanvasButton.disabled) applyCanvasDraft();
		});
	}
	for (const button of document.querySelectorAll<HTMLButtonElement>('[data-canvas-policy]')) {
		button.addEventListener('click', () => {
			canvasPolicy = button.dataset.canvasPolicy as CanvasPolicy;
			updateDesignInspector();
		});
	}
	applyCanvasButton.addEventListener('click', applyCanvasDraft);
}

/** Save slide settings; keys set to null are removed. */
async function saveSlideSettings(settings: SlideSettingsPatch, label = 'Change slide settings', record = true): Promise<boolean> {
	const state = currentState();
	if (!state || designSaving) return false;
	const before = slideSettingsPatchOf(state.slide, settings);
	if (canonicalJson(before) === canonicalJson(settings)) return true;
	designSaving = true;
	updateDesignInspector();
	try {
		const result = await mutateSlideSource('Could not save the slide settings.', (current) =>
			jsonRequest('api/slide-settings', 'PUT', { id: current.slide.id, revision: current.revision, settings }));
		if (!result) return false;
		if (record) pushHistory({ kind: 'slide-settings', label, slideId: state.slide.id, before, after: settings });
		return true;
	} finally {
		designSaving = false;
		updateDesignInspector();
	}
}

/** Replace the theme or master of the presentation; null removes it. */
async function savePresentationSettings(changes: PresentationPatch, label = 'Change design', record = true): Promise<boolean> {
	if (!project || designSaving) return false;
	const before = presentationPatchOf(project, changes);
	if (canonicalJson(before) === canonicalJson(changes)) return true;
	designSaving = true;
	updateDesignInspector();
	try {
		const settingsRevision = project.settingsRevision;
		const result = await mutateSlideList('Could not save the presentation settings.', () =>
			jsonRequest('api/presentation', 'PUT', { settingsRevision, ...changes }));
		if (!result) return false;
		if (record) pushHistory({ kind: 'presentation', label, slideId: PRESENTATION_HISTORY, before, after: changes });
		await renderActiveSlide();
		return true;
	} finally {
		designSaving = false;
		updateDesignInspector();
	}
}

function themeWith(field: keyof ThemeSettings, value: string | number | undefined): ThemeSettings | null {
	const theme: ThemeSettings = { ...(project?.theme ?? {}) };
	if (value === undefined || value === '') delete theme[field];
	else (theme as Record<string, string | number>)[field] = value;
	return Object.keys(theme).length ? theme : null;
}

function masterWith(field: keyof MasterSettings, value: string): MasterSettings | null {
	const master: MasterSettings = { ...(project?.master ?? {}) };
	if (value.trim()) master[field] = value.trim();
	else delete master[field];
	return Object.keys(master).length ? master : null;
}

/** Show a color on the canvas while the picker is open; it is saved on change. */
function previewCanvasVariable(name: string, value: string) {
	viewport.querySelector<HTMLElement>('.slide-canvas')?.style.setProperty(name, value);
}

function toggleMasterElement(element: MasterElement) {
	const slide = currentSlide();
	if (!slide) return;
	const visible = !masterHidden(slide, element);
	const hide = new Set(slide.hide ?? []);
	const show = new Set(slide.show ?? []);
	const hiddenByLayout = layoutHides(slide.slideLayout).includes(element);
	if (visible) {
		show.delete(element);
		if (!hiddenByLayout) hide.add(element);
	} else {
		hide.delete(element);
		if (hiddenByLayout) show.add(element);
	}
	const list = (set: Set<MasterElement>) => set.size ? MASTER_ELEMENTS.filter((item) => set.has(item)) : null;
	void saveSlideSettings({ hide: list(hide), show: list(show) }, visible ? 'Hide master element' : 'Show master element');
}

async function chooseLogo(file: File) {
	try {
		const data = await readFileAsBase64(file);
		const response = await jsonRequest('api/assets', 'POST', { name: file.name || 'logo.png', data });
		const body = await response.json() as { path?: string; error?: string };
		if (!response.ok || !body.path) throw new Error(body.error || 'Could not store the logo.');
		await savePresentationSettings({ master: masterWith('logo', body.path) }, 'Change logo');
	} catch (error) {
		showToast(error instanceof Error ? error.message : 'Could not store the logo.');
	}
}

function saveSlideLayout(layout: string) {
	return saveSlideSettings({ layout: layout === 'default' ? null : layout }, 'Change layout');
}

function saveSlideBackground(background: string) {
	return saveSlideSettings({ background }, 'Change background');
}

function bindDesignControls() {
	bindCanvasControls();
	fillSelect(slideLayoutSelect, slideLayouts.map((layout) => [layout.id, layout.label]));
	fillSelect(themePresetSelect, Object.entries(themePresets).map(([id, preset]) => [id, preset.label]));
	for (const select of document.querySelectorAll<HTMLSelectElement>('[data-theme-font]')) {
		fillSelect(select, [['', select.id === 'theme-font' ? 'Theme body font' : 'Theme heading font'], ...THEME_FONTS]);
	}
	slideLayoutSelect.addEventListener('change', () => void saveSlideLayout(slideLayoutSelect.value));
	slideSectionInput.addEventListener('change', () => {
		void saveSlideSettings({ section: slideSectionInput.value.trim() || null }, 'Change section');
	});
	slideBackgroundInput.addEventListener('input', () => previewCanvasVariable('--slide-background', slideBackgroundInput.value));
	slideBackgroundInput.addEventListener('change', () => void saveSlideBackground(slideBackgroundInput.value));
	$('#clear-slide-background').addEventListener('click', (event) => {
		event.preventDefault();
		void saveSlideSettings({ background: null }, 'Change background');
	});
	for (const button of document.querySelectorAll<HTMLButtonElement>('[data-master-toggle]')) {
		button.addEventListener('click', () => toggleMasterElement(button.dataset.masterToggle as MasterElement));
	}
	slideSkipButton.addEventListener('click', () => toggleSlideSkip());
	themePresetSelect.addEventListener('change', () => {
		const preset = themePresetSelect.value;
		// A preset replaces the custom colors and fonts.
		void savePresentationSettings({ theme: preset === 'default' ? null : { preset } }, 'Change theme');
	});
	for (const input of document.querySelectorAll<HTMLInputElement>('[data-theme-field]')) {
		const field = input.dataset.themeField as 'background' | 'foreground' | 'accent';
		input.addEventListener('input', () => previewCanvasVariable(`--slide-${field}`, input.value));
		input.addEventListener('change', () => void savePresentationSettings({ theme: themeWith(field, input.value) }, 'Change theme color'));
	}
	for (const select of document.querySelectorAll<HTMLSelectElement>('[data-theme-font]')) {
		const field = select.dataset.themeFont as 'fontFamily' | 'headingFontFamily';
		select.addEventListener('change', () => void savePresentationSettings({ theme: themeWith(field, select.value) }, 'Change theme font'));
	}
	themeFontSizeInput.addEventListener('change', () => {
		const value = themeFontSizeInput.valueAsNumber;
		if (Number.isFinite(value) && value >= 8 && value <= 200) {
			void savePresentationSettings({ theme: themeWith('fontSize', Math.round(value)) }, 'Change font size');
		}
	});
	$('#reset-theme').addEventListener('click', () => void savePresentationSettings({ theme: null }, 'Reset theme'));
	for (const input of document.querySelectorAll<HTMLInputElement>('[data-master-field]')) {
		const field = input.dataset.masterField as keyof MasterSettings;
		input.addEventListener('change', () => void savePresentationSettings({ master: masterWith(field, input.value) }, 'Change master'));
		input.addEventListener('keydown', (event) => {
			if (event.key === 'Enter') input.blur();
		});
	}
	$('#choose-logo').addEventListener('click', () => logoInput.click());
	logoInput.addEventListener('change', () => {
		const [file] = logoInput.files ?? [];
		logoInput.value = '';
		if (file) void chooseLogo(file);
	});
	$('#clear-logo').addEventListener('click', () => void savePresentationSettings({ master: masterWith('logo', '') }, 'Remove logo'));
}

async function reloadExternal() {
	const state = currentState();
	if (!state) return;
	const remote = state.remoteSlide || (await fetchProject()).slides.find((slide) => slide.id === state.slide.id);
	if (!remote) return;
	state.slide = remote;
	state.revision = remote.revision;
	state.baseLayout = emptyLayout(remote.layout);
	state.draft = clone(state.baseLayout);
	state.historyBase = clone(state.baseLayout);
	dropHistory(state.slide.id);
	state.dirty = false;
	state.epoch += 1;
	state.conflict = false;
	state.remoteSlide = undefined;
	state.lastError = undefined;
	project = await fetchProject().catch(() => project);
	if (project) project = normalizeProject(project);
	updateSlideChrome();
	applyLayoutToCanvas();
	await renderActiveSlide();
	showToast('External changes loaded');
}

async function keepLocalLayout() {
	const state = currentState();
	if (!state?.remoteSlide) return;
	state.revision = state.remoteSlide.revision;
	state.slide = state.remoteSlide;
	state.baseLayout = emptyLayout(state.remoteSlide.layout);
	state.remoteSlide = undefined;
	state.conflict = false;
	state.lastError = undefined;
	state.dirty = true;
	updateConflictBanner();
	await saveLayout(state);
}

function showToast(message: string) {
	toast.textContent = message;
	toast.classList.add('is-visible');
	window.clearTimeout(toastTimer);
	toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 2600);
}

function pollExternalChanges() {
	if (document.visibilityState !== 'visible') return;
	void refreshProject();
}

const contextMenu = createContextMenu();
// Text fields keep the browser menu for cut, copy, paste and spelling.
const nativeContextMenuSelector = 'input, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
const shortcutModifier = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
let lastPointerDownAt = -Infinity;

function whenTextIdle(action: () => void) {
	if (textEdit) finishTextEditThen(action);
	else action();
}

function runOnSlide(slideId: string, action: () => void) {
	whenTextIdle(() => {
		if (currentId === slideId) {
			action();
			return;
		}
		void selectSlide(slideId).then(() => {
			if (currentId === slideId) action();
		});
	});
}

function runOnObject(slideId: string, objectId: string, action: (object: HTMLElement) => void) {
	whenTextIdle(() => {
		// Duplicated slides share object IDs, so the slide must still match.
		if (currentId !== slideId) return;
		const movable = canvasElementById(objectId)?.closest<HTMLElement>('[data-object-id]')?.dataset.objectId;
		selectCanvasObject(objectId, Boolean(movable && selectionIds().includes(movable)));
		const object = selectedElement();
		if (object) action(object);
	});
}

/**
 * The presenter URL that starts at `slideId`. Skipped slides are not in the presentation,
 * so a skipped slide starts at the next presented slide, or at the first one when none follows.
 */
function presenterUrl(slideId = currentId) {
	const slides = project?.slides ?? [];
	const index = slides.findIndex((slide) => slide.id === slideId);
	const target = index < 0 ? undefined : slides.slice(index).find((slide) => !slide.skip);
	return target ? `${api('present/')}#${encodeURIComponent(target.id)}` : api('present/');
}

function openPresenter(slideId = currentId) {
	window.open(presenterUrl(slideId), '_blank', 'noopener,noreferrer');
}

/** Skip a slide in the presentation, or show it again. Recorded as a slide settings undo step. */
function toggleSlideSkip(slideId = currentId) {
	runOnSlide(slideId, () => {
		const slide = currentSlide();
		if (slide) void saveSlideSettings({ skip: slide.skip ? null : true }, slide.skip ? 'Show slide' : 'Skip slide');
	});
}

function slideMenuEntries(slideId: string): ContextMenuEntry[] {
	const index = project?.slides.findIndex((slide) => slide.id === slideId) ?? -1;
	return [
		{ label: 'Add slide', disabled: !project || slideMutation, action: () => runOnSlide(slideId, () => void insertEditorSlide('add')) },
		{
			label: 'Duplicate slide',
			shortcut: `${shortcutModifier}D`,
			disabled: !slideStates.has(slideId) || slideMutation,
			action: () => runOnSlide(slideId, () => void insertEditorSlide('duplicate')),
		},
		{ type: 'separator' },
		{ label: 'Move up', shortcut: '⌥↑', disabled: slideMutation || index <= 0, action: () => whenTextIdle(() => moveSlideBy(slideId, -1)) },
		{ label: 'Move down', shortcut: '⌥↓', disabled: slideMutation || index < 0 || index >= (project?.slides.length ?? 0) - 1, action: () => whenTextIdle(() => moveSlideBy(slideId, 1)) },
		{ label: 'Delete slide', disabled: slideMutation || !slideStates.has(slideId), action: () => whenTextIdle(() => void deleteSlideById(slideId)) },
		{ type: 'separator' },
		{
			label: project?.slides[index]?.skip ? 'Show slide' : 'Skip slide',
			disabled: slideMutation || !slideStates.has(slideId) || Boolean(slideStates.get(slideId)?.conflict),
			action: () => toggleSlideSkip(slideId),
		},
		{ label: 'Present from this slide', action: () => openPresenter(slideId) },
	];
}

function objectMenuEntries(object: HTMLElement): ContextMenuEntry[] {
	const objectId = canvasObjectId(object);
	const slideId = currentId;
	const state = currentState();
	const entries: ContextMenuEntry[] = [];
	if (objectId && object.matches(textObjectSelector)) {
		entries.push({
			label: 'Edit text',
			shortcut: 'Enter',
			disabled: !state || state.conflict || slideMutation,
			action: () => runOnObject(slideId, objectId, (element) => void openTextEditor(element)),
		});
		const list = listTarget(object);
		for (const kind of (['bulleted', 'numbered', 'paragraphs'] as const).filter((candidate) => list && candidate !== list.kind)) {
			entries.push({
				label: LIST_COMMANDS[kind],
				disabled: !state || state.conflict || slideMutation,
				action: () => runOnObject(slideId, objectId, () => void setListKind(kind)),
			});
		}
		entries.push({ type: 'separator' });
	}
	if (objectId && object.matches(croppableSelector)) {
		const disabled = !state || state.conflict || slideMutation || isLocked(objectId);
		entries.push(
			{ label: 'Crop', shortcut: 'Enter', disabled, action: () => runOnObject(slideId, objectId, () => void beginCropEdit()) },
			{
				label: 'Reset crop',
				disabled: disabled || !effectiveCrop(state?.draft.objects[objectId]),
				action: () => runOnObject(slideId, objectId, resetCrop),
			},
			{ type: 'separator' },
		);
	}
	const movable = object.closest<HTMLElement>('[data-object-id]')?.dataset.objectId;
	if (movable) {
		const busy = !state || state.conflict || slideMutation;
		const select = (action: () => void) => () => runOnObject(slideId, objectId ?? movable, () => action());
		const ids = selectionIds().includes(movable) ? selectionIds() : [movable];
		const commands = selectionCommands(ids);
		entries.push(
			{ label: 'Cut', shortcut: `${shortcutModifier}X`, disabled: busy || ids.every(isLocked), action: select(() => void cutSelectedObjects()) },
			{ label: 'Copy', shortcut: `${shortcutModifier}C`, disabled: !state, action: select(() => void copySelectedObjects()) },
			{ label: 'Paste', shortcut: `${shortcutModifier}V`, disabled: busy || !objectClipboard, action: () => runOnSlide(slideId, () => void pasteObjects()) },
			{ label: 'Duplicate', disabled: busy, action: select(() => void duplicateSelectedObjects()) },
			{ label: 'Delete', shortcut: '⌫', disabled: busy || ids.every(isLocked), action: select(() => void deleteSelectedObject()) },
			{ type: 'separator' },
			{ label: 'Group', shortcut: `${shortcutModifier}G`, disabled: busy || !commands.group, action: select(groupSelection) },
			{ label: 'Ungroup', shortcut: `${shortcutModifier}⇧G`, disabled: busy || !commands.ungroup, action: select(ungroupSelection) },
			commands.unlock
				? { label: 'Unlock', shortcut: `${shortcutModifier}⇧L`, disabled: busy, action: select(() => setSelectionLocked(false)) }
				: { label: 'Lock', shortcut: `${shortcutModifier}L`, disabled: busy, action: select(() => setSelectionLocked(true)) },
			{ type: 'separator' },
		);
	}
	return [...entries, ...slideMenuEntries(slideId)];
}

function canvasMenuEntries(anchor?: { x: number; y: number }): ContextMenuEntry[] {
	const disabled = !project || slideFrame.hidden !== false;
	return [
		{ label: 'Zoom in', disabled, action: () => setZoom(activeScale() * 1.12, anchor) },
		{ label: 'Zoom out', disabled, action: () => setZoom(activeScale() / 1.12, anchor) },
		{ label: 'Fit slide to view', disabled, action: setFitZoom },
		{ type: 'separator' },
		{ label: 'Paste', shortcut: `${shortcutModifier}V`, disabled: disabled || !objectClipboard || slideMutation, action: () => void pasteObjects() },
		{ type: 'separator' },
		...slideMenuEntries(currentId),
	];
}

function editorMenuEntries(): ContextMenuEntry[] {
	const saveButton = $<HTMLButtonElement>('#save-button');
	const dark = document.documentElement.dataset.editorTheme === 'dark';
	return [
		{ label: 'Undo', shortcut: `${shortcutModifier}Z`, disabled: undoButton.disabled, action: () => void stepHistory('undo') },
		{ label: 'Redo', shortcut: `${shortcutModifier}⇧Z`, disabled: redoButton.disabled, action: () => void stepHistory('redo') },
		{ type: 'separator' },
		{ label: 'Save', shortcut: `${shortcutModifier}S`, disabled: saveButton.disabled, action: () => saveButton.click() },
		{ label: dark ? 'Switch to light theme' : 'Switch to dark theme', action: () => $('#theme-toggle').click() },
		{ type: 'separator' },
		{ label: currentSlide() ? 'Present from this slide' : 'Present', action: () => openPresenter() },
	];
}

// Top command bars. The Edit and Slide tabs run the same functions as the context
// menus, the Inspector and the tool strip, and disable commands by the same rules.
type BarCommand =
	| 'cut' | 'copy' | 'paste' | 'duplicate' | 'delete' | 'group' | 'ungroup' | 'lock' | 'arrange' | 'align'
	| 'add-slide' | 'duplicate-slide' | 'delete-slide' | 'move-slide-up' | 'move-slide-down' | 'skip-slide' | 'slide-size' | 'theme';

const commandArea = $('.work-bar');
const barLayoutSelect = $<HTMLSelectElement>('#bar-slide-layout');
const barTransitionSelect = $<HTMLSelectElement>('#bar-slide-transition');
const barBackgroundInput = $<HTMLInputElement>('#bar-slide-background');
const ALIGN_COMMANDS: [AlignEdge, string][] = [
	['left', 'Align left edges'], ['center', 'Align centers horizontally'], ['right', 'Align right edges'],
	['top', 'Align top edges'], ['middle', 'Align centers vertically'], ['bottom', 'Align bottom edges'],
];
const ARRANGE_COMMANDS: ['front' | 'forward' | 'backward' | 'back', string][] = [
	['front', 'Bring to front'], ['forward', 'Bring forward'], ['backward', 'Send backward'], ['back', 'Send to back'],
];
let refreshToolbars: (() => void)[] = [];
let commandMenuTrigger: HTMLButtonElement | undefined;
let commandMenuClosed = { trigger: undefined as HTMLButtonElement | undefined, at: -Infinity };

function commandState(command: BarCommand): { disabled: boolean; pressed?: boolean } {
	const state = currentState();
	const busy = !state || Boolean(state.conflict) || slideMutation;
	const ids = selectionIds();
	const index = project?.slides.findIndex((slide) => slide.id === currentId) ?? -1;
	switch (command) {
		case 'cut': return { disabled: busy || !ids.length || isLocked(selectedMovableId()) };
		case 'copy': return { disabled: !state || !ids.length };
		case 'paste': return { disabled: busy || !objectClipboard };
		case 'duplicate': return { disabled: busy || !ids.length };
		case 'delete': return { disabled: busy || !ids.length || ids.every(isLocked) };
		case 'group': return { disabled: busy || !selectionCommands(ids).group };
		case 'ungroup': return { disabled: busy || !selectionCommands(ids).ungroup };
		case 'lock': return { disabled: busy || !ids.length, pressed: selectionCommands(ids).unlock };
		case 'arrange':
		case 'align': return { disabled: busy || !ids.length };
		case 'add-slide': return { disabled: !project || slideMutation };
		case 'duplicate-slide':
		case 'delete-slide': return { disabled: !state || slideMutation };
		case 'move-slide-up': return { disabled: slideMutation || index <= 0 };
		case 'move-slide-down': return { disabled: slideMutation || index < 0 || index >= (project?.slides.length ?? 0) - 1 };
		case 'skip-slide': return { disabled: busy, pressed: Boolean(state?.slide.skip) };
		case 'slide-size':
		case 'theme': return { disabled: !project };
	}
}

/** Enable, disable and press the command bar controls for the current slide and selection. */
function updateCommandBars() {
	for (const button of commandArea.querySelectorAll<HTMLButtonElement>('[data-command]')) {
		const { disabled, pressed } = commandState(button.dataset.command as BarCommand);
		button.disabled = disabled;
		if (pressed !== undefined) setPressed(button, pressed);
	}
	const slide = currentSlide();
	const state = currentState();
	const designBusy = !slide || designSaving || slideMutation || Boolean(state?.conflict);
	barLayoutSelect.disabled = designBusy;
	barBackgroundInput.disabled = designBusy;
	barTransitionSelect.disabled = !slide || Boolean(state?.conflict || state?.saving);
	if (slide && project) {
		if (document.activeElement !== barLayoutSelect) selectValue(barLayoutSelect, slide.slideLayout ?? 'default');
		if (document.activeElement !== barTransitionSelect) barTransitionSelect.value = slide.transition ?? 'none';
		setColorField(barBackgroundInput, slide.background ?? resolveTheme(project.theme).background);
		barBackgroundInput.title = `Background: ${slide.background ?? 'Theme'}`;
	}
	for (const refresh of refreshToolbars) refresh();
}

function arrangeMenuEntries(): ContextMenuEntry[] {
	const disabled = commandState('arrange').disabled;
	return ARRANGE_COMMANDS.map(([order, label]) => ({ label, disabled, action: () => whenTextIdle(() => arrangeSelected(order)) }));
}

function alignMenuEntries(): ContextMenuEntry[] {
	const disabled = commandState('align').disabled;
	return [
		...ALIGN_COMMANDS.map(([edge, label]) => ({ label, disabled, action: () => whenTextIdle(() => alignSelection(edge)) })),
		{ type: 'separator' },
		...(['horizontal', 'vertical'] as const).map((axis) => ({
			label: `Distribute ${axis}ly`,
			disabled: disabled || selectionIds().length < 3,
			action: () => whenTextIdle(() => distributeSelection(axis)),
		})),
	];
}

/** Open an Arrange or Align menu below its button, like a menu button. */
function openCommandMenu(trigger: HTMLButtonElement, label: string, items: ContextMenuEntry[], fromKeyboard: boolean) {
	const rect = trigger.getBoundingClientRect();
	contextMenu.open({ label, items, x: rect.left, y: rect.bottom + 4, focusFirstItem: fromKeyboard });
	if (!contextMenu.isOpen()) return;
	commandMenuTrigger = trigger;
	trigger.setAttribute('aria-expanded', 'true');
}

/** Clear the selection and bring a presentation setting into view in the Inspector. */
function showPresentationSetting(control: HTMLElement) {
	whenTextIdle(() => {
		if (selectionIds().length) selectCanvasObject('');
		control.scrollIntoView({ block: 'center' });
		control.focus({ preventScroll: true });
	});
}

function runCommand(command: BarCommand, trigger: HTMLButtonElement, fromKeyboard: boolean) {
	switch (command) {
		case 'cut': whenTextIdle(() => void cutSelectedObjects()); break;
		case 'copy':
			whenTextIdle(() => void copySelectedObjects().then((copied) => {
				if (copied) showToast('Copied');
				updateCommandBars();
			}));
			break;
		case 'paste': whenTextIdle(() => void pasteObjects()); break;
		case 'duplicate': whenTextIdle(() => void duplicateSelectedObjects()); break;
		case 'delete': whenTextIdle(() => void deleteSelectedObject()); break;
		case 'group': whenTextIdle(groupSelection); break;
		case 'ungroup': whenTextIdle(ungroupSelection); break;
		case 'lock': whenTextIdle(() => setSelectionLocked(!selectionCommands(selectionIds()).unlock)); break;
		case 'arrange': openCommandMenu(trigger, 'Arrange', arrangeMenuEntries(), fromKeyboard); break;
		case 'align': openCommandMenu(trigger, 'Align', alignMenuEntries(), fromKeyboard); break;
		case 'add-slide': void insertEditorSlide('add'); break;
		case 'duplicate-slide': void insertEditorSlide('duplicate'); break;
		case 'delete-slide': whenTextIdle(() => void deleteSlideById(currentId)); break;
		case 'move-slide-up': whenTextIdle(() => moveSlideBy(currentId, -1)); break;
		case 'move-slide-down': whenTextIdle(() => moveSlideBy(currentId, 1)); break;
		case 'skip-slide': toggleSlideSkip(); break;
		case 'slide-size': showPresentationSetting(canvasPresetSelect); break;
		case 'theme': showPresentationSetting(themePresetSelect); break;
	}
}

function bindCommandBars() {
	bindTablist($('#rail-tabs'));
	bindTablist($('#work-tabs'), () => updateCommandBars());
	refreshToolbars = [...commandArea.querySelectorAll<HTMLElement>('[role="toolbar"]')].map(bindToolbar);
	const mac = shortcutModifier === '⌘';
	for (const control of commandArea.querySelectorAll<HTMLElement>('[data-command], [data-insert]')) {
		const name = control.getAttribute('aria-label') ?? control.textContent?.trim() ?? '';
		const shortcut = control.dataset.shortcut ? formatShortcut(control.dataset.shortcut, mac) : undefined;
		if (shortcut) control.setAttribute('aria-keyshortcuts', shortcut.aria);
		if (!control.title) control.title = shortcut ? `${name} (${shortcut.label})` : name;
	}
	for (const button of commandArea.querySelectorAll<HTMLButtonElement>('[data-command]')) {
		const command = button.dataset.command as BarCommand;
		button.addEventListener('click', (event) => {
			// A click on the button of an open menu closes it; the menu closed on pointerdown.
			if (commandMenuClosed.trigger === button && event.timeStamp - commandMenuClosed.at < 400) return;
			runCommand(command, button, event.detail === 0);
		});
		if (button.getAttribute('aria-haspopup') === 'menu') {
			button.addEventListener('keydown', (event) => {
				if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
				event.preventDefault();
				event.stopPropagation();
				runCommand(command, button, true);
			});
		}
	}
	new MutationObserver(() => {
		if (!contextMenu.element.hidden || !commandMenuTrigger) return;
		commandMenuTrigger.setAttribute('aria-expanded', 'false');
		commandMenuClosed = { trigger: commandMenuTrigger, at: performance.now() };
		commandMenuTrigger = undefined;
	}).observe(contextMenu.element, { attributes: true, attributeFilter: ['hidden'] });
	// Copy and paste from the keyboard or a context menu do not refresh the bars,
	// so refresh them when the pointer or focus arrives.
	commandArea.addEventListener('pointerenter', () => updateCommandBars());
	commandArea.addEventListener('focusin', (event) => {
		if (!(event.relatedTarget instanceof Node && commandArea.contains(event.relatedTarget))) updateCommandBars();
	});

	fillSelect(barLayoutSelect, slideLayouts.map((layout) => [layout.id, layout.label]));
	barTransitionSelect.replaceChildren(...[...slideTransitionSelect.options].map((option) => option.cloneNode(true)));
	barLayoutSelect.addEventListener('change', () => void saveSlideLayout(barLayoutSelect.value).finally(updateCommandBars));
	barTransitionSelect.addEventListener('change', () => void saveSlideTransition(barTransitionSelect.value as Transition).finally(updateCommandBars));
	barBackgroundInput.addEventListener('input', () => previewCanvasVariable('--slide-background', barBackgroundInput.value));
	barBackgroundInput.addEventListener('change', () => void saveSlideBackground(barBackgroundInput.value).finally(updateCommandBars));
	updateCommandBars();
}

function contextMenuPoint(event: MouseEvent, target: Element, fromPointer: boolean) {
	if (fromPointer && (event.clientX || event.clientY)) return { x: event.clientX, y: event.clientY };
	// Keyboard-opened menus appear over the focused element.
	const rect = target.getBoundingClientRect();
	return {
		x: Math.min(Math.max(rect.left + rect.width / 2, 0), window.innerWidth),
		y: Math.min(Math.max(rect.top + rect.height / 2, 0), window.innerHeight),
	};
}

function openEditorContextMenu(event: MouseEvent) {
	const target = eventTargetElement(event);
	if (!target) return;
	if (contextMenu.element.contains(target)) {
		event.preventDefault();
		return;
	}
	// Shift + right-click keeps the browser menu available, for example to inspect elements.
	if (event.shiftKey || target.closest(nativeContextMenuSelector)) {
		contextMenu.close(false);
		return;
	}
	event.preventDefault();
	// Keyboard-generated contextmenu pointer events have an empty pointerType.
	// Browsers that dispatch a plain MouseEvent fall back to recent pointer input.
	const pointerType = 'pointerType' in event ? (event as PointerEvent).pointerType : undefined;
	const fromPointer = pointerType !== undefined ? pointerType !== '' : event.timeStamp - lastPointerDownAt < 1000;
	const point = contextMenuPoint(event, target, fromPointer);
	const open = (label: string, items: ContextMenuEntry[]) => contextMenu.open({ label, items, ...point, focusFirstItem: !fromPointer });
	// Right-clicking selects the target like a left click, except during text
	// editing, where the menu actions commit the text before they run.
	const select = (action: () => void) => {
		if (!textEdit) action();
	};

	const slideCard = target.closest<HTMLElement>('#slide-list .slide-card');
	const cardSlideId = slideCard?.dataset.slideId;
	if (cardSlideId && slideStates.has(cardSlideId)) {
		select(() => void selectSlide(cardSlideId));
		open('Slide actions', slideMenuEntries(cardSlideId));
		return;
	}

	const listItem = target.closest<HTMLElement>('#object-list .object-list-item');
	const listObjectId = listItem?.dataset.listObjectId;
	if (listObjectId) {
		select(() => {
			const movable = canvasElementById(listObjectId)?.closest<HTMLElement>('[data-object-id]')?.dataset.objectId;
			if (movable && selectionIds().includes(movable) && selectionIds().length > 1) return;
			enteredGroup = movable ? objectGroup(movable) : undefined;
			selectCanvasObject(listObjectId);
		});
		const object = [...viewport.querySelectorAll<HTMLElement>(canvasObjectSelector)].find((element) => canvasObjectId(element) === listObjectId);
		open('Object actions', object ? objectMenuEntries(object) : slideMenuEntries(currentId));
		return;
	}

	if (stageArea.contains(target) && currentSlide() && !slideFrame.hidden) {
		const handle = target.closest('[data-editor-resize-handle], [data-editor-line-handle], [data-editor-move-table]');
		const object = handle
			? (handle.matches('[data-editor-move-table]') ? selectedMarkdownTable() : selectedElement())
			: viewport.contains(target) ? target.closest<HTMLElement>(canvasObjectSelector) : null;
		const objectId = canvasObjectId(object);
		if (object && objectId) {
			// Right-clicking keeps a selection that contains the object and selects
			// a whole group, so the menu acts on them. Locked objects can be
			// right-clicked to unlock them.
			const movable = object.closest<HTMLElement>('[data-object-id]')?.dataset.objectId;
			select(() => {
				if (movable && selectionIds().includes(movable)) return;
				const group = movable ? objectGroup(movable) : undefined;
				if (movable && group && group !== enteredGroup) selectObjects(withGroups([movable]));
				else selectCanvasObject(objectId);
			});
			open('Object actions', objectMenuEntries(object));
			return;
		}
		select(() => selectCanvasObject(''));
		const rect = stageArea.getBoundingClientRect();
		const insideStage = point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
		open('Canvas actions', canvasMenuEntries(insideStage ? stagePoint(point.x, point.y) : undefined));
		return;
	}

	open('Editor actions', editorMenuEntries());
}

stageArea.addEventListener('pointerdown', (event) => {
	if (!event.isPrimary || event.button !== 0) return;
	const target = eventTargetElement(event);
	if (textEdit) {
		textEdit.outsidePointerDown = target && !textEdit.input?.contains(target)
			? { x: event.clientX, y: event.clientY } : undefined;
		return;
	}
	if (target?.closest('.tool-strip, .crop-bar')) return;
	if (!target?.closest(`${canvasObjectSelector}, [data-editor-resize-handle], [data-editor-line-handle], [data-editor-move-table]`) || lockedTarget(target)) {
		const additive = event.shiftKey || event.metaKey || event.ctrlKey;
		if (!additive) selectCanvasObject('');
		beginMarquee(event, additive);
	}
});

/** Drag on empty canvas or pasteboard to select every object the rectangle touches. */
function beginMarquee(event: PointerEvent, additive: boolean) {
	if (!project || !canvasReady() || !viewport.querySelector('.slide-canvas')) return;
	const start = { x: event.clientX, y: event.clientY };
	const initial = additive ? selectionIds() : [];
	let marquee: HTMLElement | undefined;
	const onMove = (moveEvent: PointerEvent) => {
		if (moveEvent.pointerId !== event.pointerId) return;
		const left = Math.min(start.x, moveEvent.clientX);
		const top = Math.min(start.y, moveEvent.clientY);
		const width = Math.abs(moveEvent.clientX - start.x);
		const height = Math.abs(moveEvent.clientY - start.y);
		if (!marquee && Math.hypot(width, height) < 4) return;
		const stageRect = stageArea.getBoundingClientRect();
		if (!marquee) {
			marquee = document.createElement('div');
			marquee.className = 'editor-marquee';
			marquee.setAttribute('aria-hidden', 'true');
			stageArea.append(marquee);
		}
		Object.assign(marquee.style, { left: `${left - stageRect.left}px`, top: `${top - stageRect.top}px`, width: `${width}px`, height: `${height}px` });
		const hits = [...viewport.querySelectorAll<HTMLElement>('.slide-canvas [data-object-id]')].filter((element) => {
			if (element.parentElement?.closest('[data-object-id]')) return false;
			if (isLocked(element.dataset.objectId)) return false;
			const rect = element.getBoundingClientRect();
			return rect.width > 0 && rect.right >= left && rect.left <= left + width && rect.bottom >= top && rect.top <= top + height;
		}).map((element) => element.dataset.objectId!);
		const ids = [...initial, ...withGroups(hits).filter((id) => !initial.includes(id))];
		if (ids.join() !== selectionIds().join()) selectObjects(ids);
	};
	const onUp = (upEvent: PointerEvent) => {
		if (upEvent.pointerId !== event.pointerId) return;
		marquee?.remove();
		window.removeEventListener('pointermove', onMove);
		window.removeEventListener('pointerup', onUp);
		window.removeEventListener('pointercancel', onUp);
	};
	window.addEventListener('pointermove', onMove);
	window.addEventListener('pointerup', onUp);
	window.addEventListener('pointercancel', onUp);
}

stageArea.addEventListener('pointercancel', (event) => {
	if (textEdit && event.isPrimary) textEdit.outsidePointerDown = undefined;
});

stageArea.addEventListener('click', (event) => {
	const target = eventTargetElement(event);
	if (!textEdit || !target || event.button !== 0 || event.detail === 0) return;
	const start = textEdit.outsidePointerDown;
	textEdit.outsidePointerDown = undefined;
	if (!start || textEdit.input?.contains(target) || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return;
	const object = lockedTarget(target) ? null : target.closest<HTMLElement>(canvasObjectSelector);
	const id = canvasObjectId(object) ?? (target.closest('[data-editor-resize-handle], [data-editor-line-handle]') ? selectedObjectId : '');
	event.preventDefault();
	finishTextEditThen(() => selectCanvasObject(id));
});

objectList?.addEventListener('click', (event) => {
	const button = eventTargetElement(event)?.closest<HTMLButtonElement>('button.object-list-item');
	const id = button?.dataset.listObjectId;
	if (!id) return;
	// The list selects one object, also inside a group or when it is locked.
	const select = () => {
		const movable = canvasElementById(id)?.closest<HTMLElement>('[data-object-id]')?.dataset.objectId;
		enteredGroup = movable ? objectGroup(movable) : undefined;
		selectCanvasObject(id);
		bringSelectedObjectIntoView();
	};
	if (textEdit) {
		finishTextEditThen(select);
		return;
	}
	select();
});

window.addEventListener('pointerdown', (event) => {
	lastPointerDownAt = event.timeStamp;
}, true);
document.addEventListener('contextmenu', openEditorContextMenu);

undoButton.addEventListener('click', () => queueSlideCommand(() => stepHistory('undo')));
redoButton.addEventListener('click', () => queueSlideCommand(() => stepHistory('redo')));
for (const button of toolButtons) {
	button.addEventListener('click', () => {
		const kind = button.dataset.insert;
		if (kind === 'image') imageInput.click();
		else if (kind === 'text' || kind === 'rectangle' || kind === 'ellipse' || kind === 'line' || kind === 'arrow' || kind === 'list') insertStandardObject(kind);
	});
}
imageInput.addEventListener('change', () => {
	const [file] = imageInput.files ?? [];
	imageInput.value = '';
	if (file) void insertImageFile(file);
});
stageArea.addEventListener('dragover', (event) => {
	if (!event.dataTransfer?.types.includes('Files') || !currentSlide()) return;
	event.preventDefault();
	event.dataTransfer.dropEffect = 'copy';
	stageArea.classList.add('is-file-over');
});
stageArea.addEventListener('dragleave', (event) => {
	if (!stageArea.contains(event.relatedTarget as Node | null)) stageArea.classList.remove('is-file-over');
});
stageArea.addEventListener('drop', (event) => {
	stageArea.classList.remove('is-file-over');
	const file = [...(event.dataTransfer?.files ?? [])].find((candidate) => candidate.type.startsWith('image/'));
	if (!file) return;
	event.preventDefault();
	const canvas = viewport.querySelector<HTMLElement>('.slide-canvas');
	const rect = canvas?.getBoundingClientRect();
	const point = rect && project ? {
		x: (event.clientX - rect.left) / (rect.width / project.width),
		y: (event.clientY - rect.top) / (rect.height / project.height),
	} : undefined;
	void insertImageFile(file, point);
});
let pendingInternalPaste = 0;
document.addEventListener('paste', (event) => {
	const target = eventTargetElement(event);
	if (textEdit || target?.closest(nativeContextMenuSelector)) return;
	const file = [...(event.clipboardData?.files ?? [])].find((candidate) => candidate.type.startsWith('image/'));
	if (!file) return;
	event.preventDefault();
	window.clearTimeout(pendingInternalPaste);
	void insertImageFile(file);
});

addSlideButton.addEventListener('click', () => void insertEditorSlide('add'));
duplicateSlideButton.addEventListener('click', () => void insertEditorSlide('duplicate'));
$('#save-button').addEventListener('click', () => {
	if (textEdit) void saveText();
	else void saveLayout();
});
$('#keep-local').addEventListener('click', () => void keepLocalLayout());
$('#reload-external').addEventListener('click', () => void reloadExternal());
$('#zoom-in').addEventListener('click', () => setZoom(activeScale() * 1.12));
$('#zoom-out').addEventListener('click', () => setZoom(activeScale() / 1.12));
$('#fit-canvas').addEventListener('click', setFitZoom);
stageArea.addEventListener('wheel', handleStageWheel, { passive: false });
stageArea.addEventListener('gesturestart', zoomFromWebKitGesture, { passive: false });
stageArea.addEventListener('gesturechange', zoomFromWebKitGesture, { passive: false });
stageArea.addEventListener('gestureend', zoomFromWebKitGesture, { passive: false });
window.addEventListener('gestureend', () => { webkitGestureStartScale = undefined; });
window.addEventListener('keydown', (event: KeyboardEvent) => {
	if (event.key === 'Control') physicalControlDown = true;
});
window.addEventListener('keyup', (event: KeyboardEvent) => {
	if (event.key === 'Control') physicalControlDown = false;
});
window.addEventListener('blur', () => {
	webkitGestureStartScale = undefined;
	physicalControlDown = false;
});
$('#theme-toggle').addEventListener('click', () => {
	const nextTheme = document.documentElement.dataset.editorTheme === 'dark' ? 'light' : 'dark';
	document.documentElement.dataset.editorTheme = nextTheme;
	localStorage.setItem('mekurist-editor-theme', nextTheme);
});
bindStyleControls();
bindDesignControls();
bindCommandBars();
slideTransitionSelect.addEventListener('change', () => void saveSlideTransition(slideTransitionSelect.value as Transition));
['position-x', 'position-y', 'size-width', 'size-height', 'rotation'].forEach((id) => {
	$(`#${id}`).addEventListener('input', updateObjectFromInput);
});

window.addEventListener('keydown', (event) => {
	if (cropEdit) {
		handleCropKey(event);
		return;
	}
	if (textEdit) {
		if (event.isComposing) return;
		if (event.target === textEdit.input && textEdit.input instanceof HTMLTextAreaElement && textEdit.object.dataset.textKind === 'list' &&
			!event.altKey && !event.metaKey && !event.ctrlKey && ['Enter', 'Tab', 'Backspace'].includes(event.key)) {
			handleListKey(event, textEdit.input);
			return;
		}
		if (event.target === textEdit.input && event.key === 'Tab' && textEdit.object.dataset.textKind === 'tableCell') {
			const cells = [...(textEdit.object.closest('table')?.querySelectorAll<HTMLElement>('[data-text-kind="tableCell"]') ?? [])];
			const next = cells[cells.indexOf(textEdit.object) + (event.shiftKey ? -1 : 1)];
			const nextId = canvasObjectId(next);
			if (nextId) {
				event.preventDefault();
				finishTextEditThen(() => {
					selectCanvasObject(nextId);
					const nextCell = selectedElement();
					if (nextCell) void openTextEditor(nextCell);
				});
			}
			return;
		}
		if (event.target === textEdit.input && textEdit.object.matches('[data-text-kind="tableCell"], [data-text-kind="heading"]') &&
			event.key === 'Enter' && event.shiftKey) {
			event.preventDefault();
			return;
		}
		if (event.target === textEdit.input && textEdit.input instanceof HTMLDivElement &&
			event.key === 'Enter' && event.shiftKey && !textEdit.saving) {
			event.preventDefault();
			insertRichText(textEdit.input, '\n');
			return;
		}
		if (event.key === 'Escape') {
			event.preventDefault();
			if (!textEdit.saving) {
				endTextEdit();
				void refreshProject();
			}
		} else if ((event.target === textEdit.input && event.key === 'Enter' && !event.shiftKey) ||
			((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's')) {
			event.preventDefault();
			void saveText();
		}
		return;
	}
	if (event.key === 'Escape') {
		selectedObjectId = '';
		extraSelection = [];
		enteredGroup = undefined;
		updateSelectionInspector();
	}
	if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
		event.preventDefault();
		void saveLayout();
		return;
	}
	const target = event.target;
	const inTextField = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
	if ((event.metaKey || event.ctrlKey) && !event.altKey && !inTextField &&
		(event.key.toLowerCase() === 'z' || (event.key.toLowerCase() === 'y' && !event.shiftKey))) {
		event.preventDefault();
		const direction = event.key.toLowerCase() === 'y' || event.shiftKey ? 'redo' : 'undo';
		queueSlideCommand(() => stepHistory(direction));
		return;
	}
	if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
	if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'd') {
		event.preventDefault();
		void insertEditorSlide('duplicate');
	}
	const selected = selectedElement();
	const targetElement = target instanceof Element ? target : null;
	const inObjectList = Boolean(targetElement?.closest('#object-list'));
	const inSlideList = Boolean(targetElement?.closest('#slide-list'));
	const modifier = event.metaKey || event.ctrlKey;
	const textSelected = !(document.getSelection()?.isCollapsed ?? true);
	if (modifier && !event.altKey && !inSlideList && selectedMovableId() && ['g', 'l'].includes(event.key.toLowerCase())) {
		// ⌘G / ⇧⌘G group and ungroup, ⌘L / ⇧⌘L lock and unlock the selection.
		event.preventDefault();
		if (event.key.toLowerCase() === 'g') {
			if (event.shiftKey) ungroupSelection();
			else groupSelection();
		} else setSelectionLocked(!event.shiftKey);
		return;
	}
	if (modifier && !event.altKey && !event.shiftKey && !inSlideList) {
		const key = event.key.toLowerCase();
		if (key === 'c' && selectedMovableId() && !textSelected) {
			event.preventDefault();
			void copySelectedObjects().then((copied) => { if (copied) showToast('Copied'); });
			return;
		}
		if (key === 'x' && selectedMovableId() && !textSelected) {
			event.preventDefault();
			void cutSelectedObjects();
			return;
		}
		if (key === 'a' && currentSlide() && !inObjectList && !textSelected) {
			event.preventDefault();
			const canvas = viewport.querySelector<HTMLElement>('.slide-canvas');
			const all = [...(canvas?.querySelectorAll<HTMLElement>('[data-object-id]') ?? [])]
				.filter((element) => !element.parentElement?.closest('[data-object-id]') && !isLocked(element.dataset.objectId))
				.map((element) => element.dataset.objectId!);
			enteredGroup = undefined;
			selectObjects(all);
			return;
		}
		if ((key === 'b' || key === 'i' || key === 'u') && selectedMovableId() && !movableElement()?.matches(`${imageSelector}, [data-mekurist-component="Shape"], ${lineSelector}`)) {
			event.preventDefault();
			if (key === 'b') toggleBold();
			else if (key === 'i') toggleItalic();
			else toggleDecoration('underline');
			return;
		}
		if (key === 'v' && objectClipboard) {
			// A paste event carrying an image file replaces this internal paste.
			window.clearTimeout(pendingInternalPaste);
			pendingInternalPaste = window.setTimeout(() => void pasteObjects(), 60);
			return;
		}
	}
	if ((event.key === 'Delete' || event.key === 'Backspace') && !modifier && !inSlideList && selectedMovableId()) {
		event.preventDefault();
		void deleteSelectedObject();
		return;
	}
	if (!modifier && !event.altKey && !inSlideList && !inObjectList && currentSlide() && !slideMutation) {
		const tool = ({ t: 'text', r: 'rectangle', o: 'ellipse', l: 'line', a: 'arrow', b: 'list' } as const)[event.key.toLowerCase() as 't' | 'r' | 'o' | 'l' | 'a' | 'b'];
		if (tool) {
			event.preventDefault();
			insertStandardObject(tool);
			return;
		}
		if (event.key.toLowerCase() === 'i') {
			event.preventDefault();
			imageInput.click();
			return;
		}
	}
	const focusedCanvasObject = targetElement?.closest<HTMLElement>('.slide-canvas [data-object-id], .slide-canvas [data-text-target]');
	const verticalArrow = event.key === 'ArrowUp' || event.key === 'ArrowDown';
	const focusedSelection = Boolean(focusedCanvasObject && selected && canvasObjectId(focusedCanvasObject) === selectedObjectId);
	if (inSlideList && !modifier && (event.key === 'Delete' || event.key === 'Backspace') && currentId) {
		event.preventDefault();
		const slideId = currentId;
		queueSlideCommand(() => deleteSlideById(slideId));
		return;
	}
	if (verticalArrow && inSlideList && event.altKey) {
		event.preventDefault();
		const slideId = currentId;
		const step = event.key === 'ArrowUp' ? -1 : 1;
		if (!drag && slideId) queueSlideCommand(() => moveSlideBy(slideId, step));
		return;
	}
	if (verticalArrow && inSlideList) {
		if (!drag && !slideMutation) {
			event.preventDefault();
			navigateSlides(event.key === 'ArrowUp' ? -1 : 1, true);
		}
		return;
	}
	if (verticalArrow && inObjectList) return;
	if (verticalArrow && !focusedSelection && !drag && !slideMutation) {
		event.preventDefault();
		navigateSlides(event.key === 'ArrowUp' ? -1 : 1);
		return;
	}
	const horizontalArrow = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
	if ((!inObjectList && !inSlideList && (horizontalArrow || (verticalArrow && focusedSelection))) && selected?.dataset.objectId) {
		event.preventDefault();
		const step = event.shiftKey ? 10 : 1;
		const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
		const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
		const ids = selectionIds().filter((id) => !isLocked(id));
		for (const id of ids) {
			const element = movableById(id);
			if (element) offsetObject(id, element, dx, dy);
		}
		if (ids.length) markLayoutChanged();
	}
});

document.documentElement.dataset.editorTheme = localStorage.getItem('mekurist-editor-theme') || 'light';
attachCanvasPan(stageArea, {
	canPan: () => Boolean(project && currentSlide() && !slideFrame.hidden && !textEdit && !drag && !slideMutation && root.getClientRects().length),
	onPan: panCamera,
});
new ResizeObserver(() => {
	if (slideFrame.hidden) return;
	fitCanvas();
}).observe(stageArea);

void refreshProject().then(() => {
	window.setInterval(pollExternalChanges, 1400);
});
