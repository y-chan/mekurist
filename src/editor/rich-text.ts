import { appendTextRun, inlineMarks, type InlineTextRun, type InlineMark } from '../../packages/core/text-format';

const protectedItem = '[data-protected-mdx]';

export function mountRichText(root: HTMLElement, runs: InlineTextRun[]) {
	const active: HTMLElement[] = [root];
	for (const { text, marks, protectedId, label } of runs) {
		let common = 0;
		while (common < marks.length && active[common + 1]?.localName === marks[common]) common++;
		active.length = common + 1;
		for (const mark of marks.slice(common)) {
			const element = document.createElement(mark);
			active.at(-1)!.append(element);
			active.push(element);
		}
		const parent = active.at(-1)!;
		if (protectedId === undefined) parent.append(document.createTextNode(text));
		else {
			const chip = document.createElement('span');
			chip.dataset.protectedMdx = String(protectedId);
			chip.contentEditable = 'false';
			chip.className = 'editor-protected-mdx';
			chip.textContent = label ?? 'MDX';
			parent.append(chip);
		}
	}

	root.addEventListener('beforeinput', (event) => {
		const selection = editingRange(root);
		const targets = event.getTargetRanges?.() ?? [];
		if ((selection && containsProtectedItem(root, selection)) || targets.some((target) => {
			const range = document.createRange();
			range.setStart(target.startContainer, target.startOffset);
			range.setEnd(target.endContainer, target.endOffset);
			return containsProtectedItem(root, range);
		})) {
			event.preventDefault();
			return;
		}
		// The browser may associate a boundary caret with the next run.
		if (event.inputType === 'insertText' && event.data && !event.isComposing) {
			const range = selection;
			const node = range?.startContainer;
			const atStyledEnd = node instanceof Text && node.parentNode !== root && range?.startOffset === node.length;
			if (range && ((range.collapsed && atStyledEnd) || precedingText(root, range))) {
				event.preventDefault();
				insertRichText(root, event.data);
			}
		}
	});
	root.addEventListener('compositionstart', () => {
		const range = editingRange(root);
		const previous = range?.collapsed && precedingText(root, range);
		if (range && previous) {
			range.setStart(previous, previous.length);
			range.collapse(true);
			setSelection(range);
		}
	});
	root.addEventListener('paste', (event) => {
		event.preventDefault();
		insertRichText(root, event.clipboardData?.getData('text/plain') ?? '');
	});
	root.addEventListener('drop', (event) => event.preventDefault());
}

function containsProtectedItem(root: HTMLElement, range: Range): boolean {
	return !range.collapsed && [...root.querySelectorAll(protectedItem)].some((chip) => range.intersectsNode(chip));
}

function editingRange(root: HTMLElement): Range | undefined {
	const selection = document.getSelection();
	if (!selection?.rangeCount) return;
	const range = selection.getRangeAt(0);
	return root.contains(range.commonAncestorContainer) ? range : undefined;
}

function setSelection(range: Range) {
	const selection = document.getSelection();
	selection?.removeAllRanges();
	selection?.addRange(range);
}

function precedingText(root: HTMLElement, range: Range): Text | undefined {
	if (range.startContainer instanceof Text && range.startOffset > 0) return;
	const caret = range.cloneRange();
	caret.collapse(true);
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
		acceptNode: (node) => node.textContent && !node.parentElement?.closest(protectedItem)
			? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
	});
	let previous: Text | undefined;
	for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
		if (caret.comparePoint(node, node.length) > 0) break;
		previous = node;
	}
	if (!previous) return;
	// An intervening line break means the caret is already on the next line.
	caret.setStart(previous, previous.length);
	return caret.cloneContents().querySelector(`br, ${protectedItem}`) ? undefined : previous;
}

export function insertRichText(root: HTMLElement, text: string) {
	if (!text) return;
	const range = editingRange(root);
	if (!range || containsProtectedItem(root, range)) return;
	const previous = precedingText(root, range);
	range.deleteContents();
	if (previous?.isConnected) range.setStart(previous, previous.length);
	range.collapse(true);
	const characterData = document.createTextNode(text);
	range.insertNode(characterData);
	range.setStart(characterData, characterData.length);
	range.collapse(true);
	setSelection(range);
	root.dispatchEvent(new Event('input', { bubbles: true }));
}

export function readRichText(root: HTMLElement): InlineTextRun[] {
	const runs: InlineTextRun[] = [];
	if (!root.textContent && root.querySelectorAll('br').length === 1) return runs;
	function visit(node: Node, marks: InlineMark[]) {
		if (node instanceof Text) {
			appendTextRun(runs, node.data, marks);
		} else if (node instanceof HTMLElement) {
			if (node.dataset.protectedMdx !== undefined) {
				runs.push({ text: '', marks, protectedId: Number(node.dataset.protectedMdx) });
				return;
			}
			if (node.localName === 'br') {
				appendTextRun(runs, '\n', marks);
				return;
			}
			const name = { b: 'strong', i: 'em', strike: 's' }[node.localName] ?? node.localName;
			const mark = inlineMarks.find((supported) => supported === name);
			for (const child of node.childNodes) visit(child, mark ? [...marks, mark] : marks);
		}
	}
	for (const child of root.childNodes) visit(child, []);
	return runs;
}
