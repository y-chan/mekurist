/**
 * Keyboard behaviour shared by the editor's tab lists and toolbars, following the
 * WAI-ARIA tabs (automatic activation) and toolbar patterns.
 */

type Focusable = HTMLButtonElement | HTMLSelectElement | HTMLInputElement;

/**
 * Switch the panels of a `role="tablist"`. Clicking a tab or moving to it with the
 * arrow keys, Home or End selects it and shows the panel named by `aria-controls`.
 */
export function bindTablist(tablist: HTMLElement, onSelect?: (tab: HTMLElement) => void) {
	const tabs = [...tablist.querySelectorAll<HTMLElement>('[role="tab"]')];
	const select = (tab: HTMLElement, moveFocus = false) => {
		for (const candidate of tabs) {
			const active = candidate === tab;
			candidate.setAttribute('aria-selected', String(active));
			candidate.tabIndex = active ? 0 : -1;
			const panel = document.getElementById(candidate.getAttribute('aria-controls') ?? '');
			if (panel) panel.hidden = !active;
		}
		if (moveFocus) tab.focus();
		onSelect?.(tab);
	};
	for (const tab of tabs) {
		tab.addEventListener('click', () => select(tab));
		tab.addEventListener('keydown', (event) => {
			const index = tabs.indexOf(tab);
			const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
				: event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length
				: event.key === 'Home' ? 0
				: event.key === 'End' ? tabs.length - 1
				: -1;
			if (next < 0) return;
			event.preventDefault();
			// The editor's window shortcuts use the arrow keys for slides and objects.
			event.stopPropagation();
			select(tabs[next], true);
		});
	}
	return { select };
}

/**
 * Give a `role="toolbar"` a single Tab stop. The arrow keys, Home and End move
 * between its enabled controls. Call the returned function after enabling or
 * disabling controls so the Tab stop stays on an enabled one.
 */
export function bindToolbar(toolbar: HTMLElement): () => void {
	const controls = () => [...toolbar.querySelectorAll<Focusable>('button, select, input')].filter((control) => !control.disabled);
	let current: Focusable | undefined;
	const refresh = () => {
		const enabled = controls();
		if (!current || !enabled.includes(current)) current = enabled[0];
		for (const control of toolbar.querySelectorAll<Focusable>('button, select, input')) control.tabIndex = control === current ? 0 : -1;
	};
	toolbar.addEventListener('focusin', (event) => {
		const target = event.target;
		if (target instanceof HTMLElement && controls().includes(target as Focusable)) {
			current = target as Focusable;
			refresh();
		}
	});
	toolbar.addEventListener('keydown', (event) => {
		if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || event.altKey || event.metaKey || event.ctrlKey) return;
		const enabled = controls();
		const index = enabled.indexOf(document.activeElement as Focusable);
		if (index < 0) return;
		const next = event.key === 'Home' ? 0
			: event.key === 'End' ? enabled.length - 1
			: (index + (event.key === 'ArrowRight' ? 1 : -1) + enabled.length) % enabled.length;
		event.preventDefault();
		event.stopPropagation();
		enabled[next].focus();
	});
	refresh();
	return refresh;
}

/**
 * Format a shortcut such as `Mod+Shift+G` like the context menus do (⌘⇧G or Ctrl+⇧G),
 * and for `aria-keyshortcuts` (Meta+Shift+G or Control+Shift+G).
 */
export function formatShortcut(shortcut: string, mac: boolean) {
	const keys = shortcut.split('+');
	const key = keys.pop() ?? '';
	const symbols: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', Delete: '⌫' };
	const label = [keys.includes('Mod') ? (mac ? '⌘' : 'Ctrl+') : '', keys.includes('Shift') ? '⇧' : '', keys.includes('Alt') ? '⌥' : '', symbols[key] ?? key].join('');
	const aria = [...keys.map((modifier) => modifier === 'Mod' ? (mac ? 'Meta' : 'Control') : modifier), key].join('+');
	return { label, aria };
}
