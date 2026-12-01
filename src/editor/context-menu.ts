export type ContextMenuEntry =
	| { type: 'separator' }
	| { label: string; shortcut?: string; disabled?: boolean; action: () => void };

export type ContextMenuRequest = {
	label: string;
	items: ContextMenuEntry[];
	/** Viewport coordinates for the menu's top-left corner. */
	x: number;
	y: number;
	/** Keyboard-opened menus focus their first item. */
	focusFirstItem: boolean;
};

const VIEWPORT_MARGIN = 8;

/**
 * A single application menu that replaces the browser's context menu. Items are
 * plain callbacks, so the caller decides which actions apply to the target.
 */
export function createContextMenu() {
	const menu = document.createElement('div');
	menu.className = 'context-menu';
	menu.id = 'editor-context-menu';
	menu.setAttribute('role', 'menu');
	menu.tabIndex = -1;
	menu.hidden = true;
	document.body.append(menu);

	let actions = new Map<HTMLElement, () => void>();
	let returnFocus: HTMLElement | null = null;

	const items = () => [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
	const isOpen = () => !menu.hidden;

	const close = (restoreFocus = true) => {
		if (!isOpen()) return;
		const focusWasInMenu = menu.contains(document.activeElement);
		menu.hidden = true;
		menu.replaceChildren();
		actions = new Map();
		const target = returnFocus;
		returnFocus = null;
		if (restoreFocus && focusWasInMenu && target?.isConnected) target.focus({ preventScroll: true });
	};

	const moveFocus = (step: number | 'first' | 'last') => {
		const list = items();
		if (!list.length) return;
		const current = list.indexOf(document.activeElement as HTMLElement);
		const index = step === 'first' ? 0
			: step === 'last' ? list.length - 1
			: current < 0 ? (step > 0 ? 0 : list.length - 1)
			: (current + step + list.length) % list.length;
		list[index].focus({ preventScroll: true });
	};

	const activate = (item: HTMLElement) => {
		if (item.getAttribute('aria-disabled') === 'true') return;
		const action = actions.get(item);
		close();
		action?.();
	};

	const open = ({ label, items: entries, x, y, focusFirstItem }: ContextMenuRequest) => {
		if (!isOpen()) {
			const active = document.activeElement;
			returnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
		}
		actions = new Map();
		menu.setAttribute('aria-label', label);
		const children: HTMLElement[] = [];
		for (const entry of entries) {
			if ('type' in entry) {
				// Skip leading, trailing, and doubled separators left by optional items.
				const previous = children.at(-1);
				if (!previous || previous.getAttribute('role') === 'separator') continue;
				const separator = document.createElement('div');
				separator.className = 'context-menu-separator';
				separator.setAttribute('role', 'separator');
				children.push(separator);
				continue;
			}
			const item = document.createElement('button');
			item.type = 'button';
			item.className = 'context-menu-item';
			item.setAttribute('role', 'menuitem');
			item.tabIndex = -1;
			if (entry.disabled) item.setAttribute('aria-disabled', 'true');
			const text = document.createElement('span');
			text.className = 'context-menu-label';
			text.textContent = entry.label;
			item.append(text);
			if (entry.shortcut) {
				const shortcut = document.createElement('span');
				shortcut.className = 'context-menu-shortcut';
				shortcut.setAttribute('aria-hidden', 'true');
				shortcut.textContent = entry.shortcut;
				item.append(shortcut);
				item.setAttribute('aria-keyshortcuts', entry.shortcut);
			}
			actions.set(item, entry.action);
			children.push(item);
		}
		while (children.at(-1)?.getAttribute('role') === 'separator') children.pop();
		if (!children.length) {
			close();
			return;
		}
		menu.replaceChildren(...children);
		menu.style.left = '0px';
		menu.style.top = '0px';
		menu.hidden = false;

		// Keep the whole menu on screen, opening to the other side of the pointer
		// when there is no room to its right or below.
		const { width, height } = menu.getBoundingClientRect();
		const maxLeft = window.innerWidth - width - VIEWPORT_MARGIN;
		const maxTop = window.innerHeight - height - VIEWPORT_MARGIN;
		const left = x > maxLeft ? x - width : x;
		const top = y > maxTop ? y - height : y;
		menu.style.left = `${Math.max(VIEWPORT_MARGIN, Math.min(left, maxLeft))}px`;
		menu.style.top = `${Math.max(VIEWPORT_MARGIN, Math.min(top, maxTop))}px`;

		if (focusFirstItem) moveFocus('first');
		else menu.focus({ preventScroll: true });
	};

	menu.addEventListener('click', (event) => {
		const item = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="menuitem"]') : null;
		if (item) activate(item);
	});
	menu.addEventListener('pointermove', (event) => {
		const item = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="menuitem"]') : null;
		if (item && document.activeElement !== item) item.focus({ preventScroll: true });
	});
	menu.addEventListener('pointerleave', () => {
		if (isOpen() && menu.contains(document.activeElement)) menu.focus({ preventScroll: true });
	});
	menu.addEventListener('keydown', (event) => {
		const handled = () => {
			event.preventDefault();
			// The editor's window shortcuts (arrow keys, Escape) must not act behind the menu.
			event.stopPropagation();
		};
		switch (event.key) {
			case 'ArrowDown': handled(); moveFocus(1); break;
			case 'ArrowUp': handled(); moveFocus(-1); break;
			case 'Home': handled(); moveFocus('first'); break;
			case 'End': handled(); moveFocus('last'); break;
			case 'Escape': handled(); close(); break;
			case 'Tab': event.stopPropagation(); close(); break;
			case 'Enter':
			case ' ': {
				handled();
				const item = document.activeElement;
				if (item instanceof HTMLElement && item.matches('[role="menuitem"]')) activate(item);
				break;
			}
			default:
				if (event.key.startsWith('Arrow')) handled();
		}
	});
	window.addEventListener('pointerdown', (event) => {
		if (isOpen() && !(event.target instanceof Node && menu.contains(event.target))) close(false);
	}, true);
	window.addEventListener('wheel', (event) => {
		if (isOpen() && !(event.target instanceof Node && menu.contains(event.target))) close(false);
	}, { capture: true, passive: true });
	window.addEventListener('resize', () => close(false));
	window.addEventListener('blur', () => close(false));

	return { open, close, isOpen, element: menu };
}
