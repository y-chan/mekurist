import { matchText, type MatchAtom, type TextMatch } from './text-match';

/**
 * Prepares two slides for a Magic Move view transition at the level of characters.
 *
 * Matched text is wrapped in spans that share a view transition name on both slides, so
 * it moves from its old place to its new one. Unmatched text outside a moving object gets
 * a name of its own, so it fades instead of popping. Every change is undone by the
 * returned function.
 */

interface DomAtom extends MatchAtom {
	/** The text node and range that draw the atom; markers and breaks have none. */
	node?: Text;
	start?: number;
	end?: number;
	/** The nearest ancestor with a view transition name; unmatched text inside it moves with it. */
	container?: Element;
	line?: number;
	visible?: boolean;
}

interface Wrap {
	start: number;
	end: number;
	name: string;
}

export interface SlideMorphOptions {
	/** Keep only text in the transition: objects other than text boxes lose their names. */
	textOnly: boolean;
	/** True when moving to a later slide. */
	forward: boolean;
}

const skippedTags = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'svg']);
const blockTags = new Set([
	'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'CAPTION', 'DD', 'DIV', 'DL', 'DT', 'FIGCAPTION', 'FIGURE',
	'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'IMG', 'LI', 'OL', 'P', 'PRE', 'SECTION',
	'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);
const formattingTags = new Set([
	'A', 'ABBR', 'B', 'CITE', 'CODE', 'DEL', 'DFN', 'EM', 'I', 'INS', 'KBD', 'MARK', 'Q', 'S', 'SAMP', 'SMALL',
	'SPAN', 'STRONG', 'SUB', 'SUP', 'U', 'VAR',
]);
const blockDisplays = new Set(['block', 'flex', 'grid', 'list-item', 'table', 'flow-root']);
const invisibleCharacter = /^[\u200b-\u200d\u2060\ufeff]+$/u;
const morphAttribute = 'data-mekurist-morph';
const graphemes = typeof Intl !== 'undefined' && 'Segmenter' in Intl
	? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
	: undefined;

function splitGraphemes(text: string): Array<{ segment: string; index: number }> {
	if (graphemes) return Array.from(graphemes.segment(text), ({ segment, index }) => ({ segment, index }));
	const result: Array<{ segment: string; index: number }> = [];
	let index = 0;
	for (const segment of text) {
		result.push({ segment, index });
		index += segment.length;
	}
	return result;
}

function transitionName(element: Element) {
	if (!(element instanceof HTMLElement || element instanceof SVGElement)) return '';
	const name = element.style.getPropertyValue('view-transition-name').trim();
	return name === 'none' ? '' : name;
}

/** Reads a slide as atoms in source order. */
function readAtoms(slide: HTMLElement): DomAtom[] {
	const root = slide.querySelector<HTMLElement>('.slide-content') ?? slide;
	const atoms: DomAtom[] = [];
	let block = 0;
	let expressions = 0;

	const lastAtom = () => atoms.at(-1);
	const pushBreak = () => {
		if (atoms.length && lastAtom()!.kind !== 'break') {
			atoms.push({ kind: 'break', key: '', block });
			block++;
		}
	};

	interface Context {
		owner?: string;
		container?: Element;
		math?: number;
		pre: boolean;
	}

	const visit = (node: Node, context: Context) => {
		if (node.nodeType === Node.TEXT_NODE) {
			readText(node as Text, context);
			return;
		}
		if (!(node instanceof Element) || skippedTags.has(node.tagName)) return;
		if (node.classList.contains('katex-mathml')) return;
		const name = transitionName(node);
		const next: Context = {
			...context,
			owner: node.getAttribute('data-object-id') ?? context.owner,
			container: name && node !== root ? node : context.container,
			pre: context.pre || node.tagName === 'PRE',
		};
		if (context.math === undefined && node.classList.contains('katex')) {
			const math = expressions++;
			atoms.push({ kind: 'marker', key: 'k:$', block, owner: next.owner });
			for (const child of node.childNodes) visit(child, { ...next, math });
			atoms.push({ kind: 'marker', key: 'k:/$', block, owner: next.owner });
			return;
		}
		// Inside math every glyph belongs to one expression, whatever KaTeX uses for layout.
		const isBlock = context.math === undefined && (blockTags.has(node.tagName) || node.hasAttribute('data-object-id') ||
			blockDisplays.has(getComputedStyle(node).display));
		const marker = context.math === undefined && !isBlock && formattingTags.has(node.tagName)
			? markerKey(node)
			: undefined;
		if (isBlock) pushBreak();
		if (node.tagName === 'BR') {
			atoms.push({ kind: 'marker', key: 'k:br', block, owner: next.owner });
			return;
		}
		if (marker) atoms.push({ kind: 'marker', key: `k:<${marker}>`, block, owner: next.owner });
		for (const child of node.childNodes) visit(child, next);
		if (marker) atoms.push({ kind: 'marker', key: `k:</${marker}>`, block, owner: next.owner });
		if (isBlock) pushBreak();
	};

	const readText = (node: Text, context: Context) => {
		const text = node.data;
		for (const { segment, index } of splitGraphemes(text)) {
			const base = { block, owner: context.owner, container: context.container, node, start: index, end: index + segment.length };
			if (invisibleCharacter.test(segment)) continue;
			if (context.math !== undefined) {
				if (!/\s/u.test(segment)) atoms.push({ ...base, kind: 'math', key: segment, math: context.math });
				continue;
			}
			if (/^\s+$/u.test(segment)) {
				if (context.pre) {
					atoms.push({ ...base, kind: 'space', key: segment === '\n' ? '\n' : ' ' });
					continue;
				}
				const previous = lastAtom();
				// Spaces collapse as they do on screen: one between words, none at the start of a block.
				if (!previous || previous.kind === 'break' || previous.kind === 'space') {
					if (previous?.kind === 'space' && previous.node === node && previous.end === index) previous.end = base.end;
					continue;
				}
				atoms.push({ ...base, kind: 'space', key: ' ' });
				continue;
			}
			atoms.push({ ...base, kind: 'char', key: segment });
		}
	};

	visit(root, { pre: false });
	return atoms;
}

/** Formatting is part of the comparison, as it is in the source: `**word**` and `word` are different runs. */
function markerKey(element: Element) {
	const tag = element.tagName.toLowerCase();
	const style = element.getAttribute('style');
	const className = element.getAttribute('class');
	if (tag === 'span' && !style && !className) return undefined;
	return [tag, className && `.${className}`, style && `{${style}}`].filter(Boolean).join('');
}

function rangeRect(atom: DomAtom) {
	const range = document.createRange();
	range.setStart(atom.node!, atom.start!);
	range.setEnd(atom.node!, atom.end!);
	return range.getBoundingClientRect();
}

/** Numbers the lines of each block, so a moving piece never wraps onto two lines. */
function measureLines(slide: HTMLElement, atoms: DomAtom[]) {
	// Rotated objects keep their line breaks, so measure them upright.
	const rotated = Array.from(slide.querySelectorAll<HTMLElement>('[style*="transform"]'));
	const transforms = rotated.map((element) => element.style.getPropertyValue('transform'));
	for (const element of rotated) element.style.setProperty('transform', 'none');
	let line = 0;
	let lineBottom = -Infinity;
	let previousBlock = -1;
	for (const atom of atoms) {
		if (!atom.node) continue;
		if (atom.block !== previousBlock) {
			previousBlock = atom.block;
			line++;
			lineBottom = -Infinity;
		}
		if (atom.kind === 'space') {
			atom.line = line;
			atom.visible = false;
			continue;
		}
		const rect = rangeRect(atom);
		atom.visible = rect.width > 0 && rect.height > 0;
		if (atom.visible) {
			if (rect.top >= lineBottom - rect.height * 0.3) {
				if (lineBottom !== -Infinity) line++;
				lineBottom = rect.bottom;
			} else {
				lineBottom = Math.max(lineBottom, rect.bottom);
			}
		}
		atom.line = line;
	}
	rotated.forEach((element, index) => {
		if (transforms[index]) element.style.setProperty('transform', transforms[index]!);
		else element.style.removeProperty('transform');
	});
}

function center(rect: DOMRect) {
	return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/** Names same-ID text boxes on both slides and removes every other name, for Shared text only. */
function limitNamesToTextObjects(from: HTMLElement, to: HTMLElement, remember: (element: HTMLElement) => void) {
	for (const slide of [from, to]) {
		for (const element of [slide, ...slide.querySelectorAll<HTMLElement>('*')]) {
			if (!element.style.getPropertyValue('view-transition-name')) continue;
			remember(element);
			element.style.setProperty('view-transition-name', 'none');
		}
	}
	const textObjects = (slide: HTMLElement) => {
		const byId = new Map<string, HTMLElement>();
		const duplicates = new Set<string>();
		for (const element of slide.querySelectorAll<HTMLElement>('[data-editable-text="true"][data-object-id]')) {
			const id = element.dataset.objectId!;
			if (byId.has(id) || duplicates.has(id)) {
				byId.delete(id);
				duplicates.add(id);
			} else byId.set(id, element);
		}
		return byId;
	};
	const toObjects = textObjects(to);
	for (const [id, fromElement] of textObjects(from)) {
		const toElement = toObjects.get(id);
		if (!toElement) continue;
		// The same ID always means the same object, however much its text changed.
		const name = `mktextobj-${Array.from(id, (character) => character.codePointAt(0)!.toString(16)).join('-')}`;
		for (const element of [fromElement, toElement]) {
			remember(element);
			element.style.setProperty('view-transition-name', name);
		}
	}
}

/**
 * Names the text of both slides for one view transition. Call before
 * `startViewTransition`; the returned function puts both slides back as they were.
 */
export function prepareSlideMorph(from: HTMLElement, to: HTMLElement, options: SlideMorphOptions): () => void {
	const originals = new Map<HTMLElement, { value: string; priority: string }>();
	const remember = (element: HTMLElement) => {
		if (!originals.has(element)) {
			originals.set(element, {
				value: element.style.getPropertyValue('view-transition-name'),
				priority: element.style.getPropertyPriority('view-transition-name'),
			});
		}
	};
	const unwraps: Array<() => void> = [];
	const style = document.createElement('style');
	const root = document.documentElement;
	const previousDirection = root.dataset.transitionDirection;
	const restore = () => {
		for (const unwrap of unwraps.splice(0).reverse()) unwrap();
		for (const [element, original] of originals) {
			if (original.value) element.style.setProperty('view-transition-name', original.value, original.priority);
			else element.style.removeProperty('view-transition-name');
		}
		originals.clear();
		style.remove();
		if (previousDirection === undefined) delete root.dataset.transitionDirection;
		else root.dataset.transitionDirection = previousDirection;
	};

	root.dataset.transitionDirection = options.forward ? 'forward' : 'backward';
	if (options.textOnly) limitNamesToTextObjects(from, to, remember);

	// The target slide is laid out at its final place while it is measured. Both slides are
	// absolutely positioned over each other, and nothing is painted before it is hidden again.
	const targetDisplay = to.style.getPropertyValue('display');
	to.style.setProperty('display', 'flex');
	try {
		morphText(options.forward ? from : to, options.forward ? to : from, options.forward, unwraps, style);
	} catch (error) {
		// A slide that cannot be read still changes, with object-level Magic Move only.
		for (const unwrap of unwraps.splice(0).reverse()) unwrap();
		console.error('Mekurist could not match the text of these slides.', error);
	} finally {
		if (targetDisplay) to.style.setProperty('display', targetDisplay);
		else to.style.removeProperty('display');
	}
	if (style.textContent) document.head.append(style);
	return restore;
}

let morphCounter = 0;

function morphText(earlierSlide: HTMLElement, laterSlide: HTMLElement, forward: boolean, unwraps: Array<() => void>, style: HTMLStyleElement) {
	const earlier = readAtoms(earlierSlide);
	const later = readAtoms(laterSlide);
	const match = matchText(earlier, later);
	measureLines(earlierSlide, earlier);
	measureLines(laterSlide, later);
	const wraps = new Map<Text, Wrap[]>();
	const addWrap = (atomList: DomAtom[], first: number, last: number, name: string) => {
		const node = atomList[first]!.node!;
		wraps.set(node, [...(wraps.get(node) ?? []), { start: atomList[first]!.start!, end: atomList[last]!.end!, name }]);
	};
	const nextName = () => `mkmorph-${(morphCounter++).toString(36)}`;
	const duplicateIndexes = {
		earlier: new Set(match.duplicates.filter((duplicate) => duplicate.side === 'earlier').map((duplicate) => duplicate.index)),
		later: new Set(match.duplicates.filter((duplicate) => duplicate.side === 'later').map((duplicate) => duplicate.index)),
	};
	const drawn = (list: DomAtom[]) => list.flatMap((atom, index) => atom.node ? [index] : []);
	const earlierDrawn = drawn(earlier);
	const laterDrawn = drawn(later);
	const laterPosition = new Map(laterDrawn.map((index, position) => [index, position]));

	namePairs(match, earlier, later, earlierDrawn, laterPosition, duplicateIndexes.earlier, addWrap, nextName);
	nameUnmatched(earlier, earlierDrawn, match.forward, duplicateIndexes.earlier, addWrap, nextName);
	nameUnmatched(later, laterDrawn, match.backward, duplicateIndexes.later, addWrap, nextName);

	// A glyph that splits off another one starts on top of it; one that merges ends on top of it.
	// Both stay opaque, so going back draws exactly the reverse.
	const rules: string[] = [];
	for (const duplicate of match.duplicates) {
		const own = duplicate.side === 'earlier' ? earlier[duplicate.index]! : later[duplicate.index]!;
		const partner = duplicate.side === 'earlier' ? later[duplicate.partner]! : earlier[duplicate.partner]!;
		if (!own.visible || !partner.visible) continue;
		const ownCenter = center(rangeRect(own));
		const partnerCenter = center(rangeRect(partner));
		const offset = `${(partnerCenter.x - ownCenter.x).toFixed(2)}px ${(partnerCenter.y - ownCenter.y).toFixed(2)}px`;
		const name = nextName();
		const list = duplicate.side === 'earlier' ? earlier : later;
		addWrap(list, duplicate.index, duplicate.index, name);
		const isOld = (duplicate.side === 'earlier') === forward;
		rules.push(
			`::view-transition-group(${name}) { animation-name: ${name}; animation-fill-mode: both; }`,
			`::view-transition-old(${name}), ::view-transition-new(${name}) { animation: none; }`,
			`@keyframes ${name} { ${isOld ? 'to' : 'from'} { translate: ${offset}; } }`,
		);
	}
	style.textContent = rules.join('\n');

	for (const [node, list] of wraps) unwraps.push(wrapText(node, list));
}

type AddWrap = (atoms: DomAtom[], first: number, last: number, name: string) => void;

/** Splits matched runs into pieces that stay in one text node and on one line on both slides. */
function namePairs(
	match: TextMatch,
	earlier: DomAtom[],
	later: DomAtom[],
	earlierDrawn: number[],
	laterPosition: Map<number, number>,
	earlierDuplicates: Set<number>,
	addWrap: AddWrap,
	nextName: () => string,
) {
	let position = 0;
	while (position < earlierDrawn.length) {
		const first = earlierDrawn[position]!;
		if (match.forward[first] === -1 || earlierDuplicates.has(first)) {
			position++;
			continue;
		}
		let end = position;
		while (end + 1 < earlierDrawn.length) {
			const current = earlierDrawn[end]!;
			const next = earlierDrawn[end + 1]!;
			const partner = match.forward[current]!;
			const nextPartner = match.forward[next]!;
			if (nextPartner === -1 || laterPosition.get(nextPartner) !== laterPosition.get(partner)! + 1) break;
			if (earlier[next]!.node !== earlier[current]!.node || earlier[next]!.line !== earlier[current]!.line) break;
			if (later[nextPartner]!.node !== later[partner]!.node || later[nextPartner]!.line !== later[partner]!.line) break;
			end++;
		}
		let start = position;
		while (start <= end && earlier[earlierDrawn[start]!]!.kind === 'space') start++;
		let stop = end;
		while (stop >= start && earlier[earlierDrawn[stop]!]!.kind === 'space') stop--;
		if (start <= stop) {
			const pieceStart = earlierDrawn[start]!;
			const pieceEnd = earlierDrawn[stop]!;
			const partnerStart = match.forward[pieceStart]!;
			const partnerEnd = match.forward[pieceEnd]!;
			let visible = true;
			for (let index = start; index <= stop && visible; index++) {
				const atom = earlierDrawn[index]!;
				visible = earlier[atom]!.kind === 'space' || (earlier[atom]!.visible === true && later[match.forward[atom]!]!.visible === true);
			}
			if (visible) {
				const name = nextName();
				addWrap(earlier, pieceStart, pieceEnd, name);
				addWrap(later, partnerStart, partnerEnd, name);
			} else {
				// Text hidden on one slide cannot move; treat it as unmatched on both.
				for (let index = start; index <= stop; index++) {
					const atom = earlierDrawn[index]!;
					match.backward[match.forward[atom]!] = -1;
					match.forward[atom] = -1;
				}
			}
		}
		position = end + 1;
	}
}

/** Names unmatched text outside moving objects, so it fades in or out instead of popping. */
function nameUnmatched(atoms: DomAtom[], drawn: number[], partners: number[], duplicates: Set<number>, addWrap: AddWrap, nextName: () => string) {
	const free = (index: number) => partners[index] === -1 && !duplicates.has(index) && !atoms[index]!.container;
	let position = 0;
	while (position < drawn.length) {
		if (!free(drawn[position]!)) {
			position++;
			continue;
		}
		let end = position;
		while (end + 1 < drawn.length) {
			const current = atoms[drawn[end]!]!;
			const next = atoms[drawn[end + 1]!]!;
			if (!free(drawn[end + 1]!) || next.node !== current.node || next.line !== current.line) break;
			end++;
		}
		let start = position;
		while (start <= end && atoms[drawn[start]!]!.kind === 'space') start++;
		let stop = end;
		while (stop >= start && atoms[drawn[stop]!]!.kind === 'space') stop--;
		let visible = false;
		for (let index = start; index <= stop && !visible; index++) visible = atoms[drawn[index]!]!.visible === true;
		if (visible) addWrap(atoms, drawn[start]!, drawn[stop]!, nextName());
		position = end + 1;
	}
}

/** Replaces a text node with text and named spans; the returned function puts the original node back. */
function wrapText(node: Text, wraps: Wrap[]) {
	const parent = node.parentNode;
	if (!parent) return () => undefined;
	const text = node.data;
	const sorted = [...wraps].sort((a, b) => a.start - b.start);
	const pieces: Node[] = [];
	let cursor = 0;
	for (const wrap of sorted) {
		if (wrap.start < cursor) continue;
		if (wrap.start > cursor) pieces.push(document.createTextNode(text.slice(cursor, wrap.start)));
		const span = document.createElement('span');
		span.setAttribute(morphAttribute, '');
		span.style.setProperty('view-transition-name', wrap.name);
		span.textContent = text.slice(wrap.start, wrap.end);
		pieces.push(span);
		cursor = wrap.end;
	}
	if (cursor < text.length) pieces.push(document.createTextNode(text.slice(cursor)));
	for (const piece of pieces) parent.insertBefore(piece, node);
	parent.removeChild(node);
	return () => {
		const anchor = pieces.find((piece) => piece.parentNode === parent);
		if (anchor) parent.insertBefore(node, anchor);
		for (const piece of pieces) piece.parentNode?.removeChild(piece);
	};
}
