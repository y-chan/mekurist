/**
 * Shared vocabulary of the standard `Line` and `Arrow` components.
 *
 * Geometry lives in the slide's layout file: the object's box spans the line's
 * length (`size.width`) and its stroke area (`size.height`), the line runs
 * horizontally through the vertical center of the box, and `rotation` turns it
 * around the box center. Stroke styles are layout `style` overrides:
 *
 * - `color`: stroke and arrowhead color (CSS color)
 * - `--line-width`: stroke width in pixels (number, or a CSS length string)
 * - `--line-style`: `solid`, `dashed` or `dotted`
 *
 * Arrowheads change the rendered markup, so they are a component prop:
 * `head="none" | "start" | "end" | "both"`.
 *
 * This module has no dependencies so the editor can import it.
 */

export type LineHead = 'none' | 'start' | 'end' | 'both';
export type LineDash = 'solid' | 'dashed' | 'dotted';

export const LINE_COMPONENTS = ['Line', 'Arrow'] as const;
export type LineComponentName = typeof LINE_COMPONENTS[number];

export const LINE_HEADS: readonly LineHead[] = ['none', 'start', 'end', 'both'];
export const LINE_DASHES: readonly LineDash[] = ['solid', 'dashed', 'dotted'];

/** Layout style keys read by the line components. */
export const LINE_WIDTH_PROPERTY = '--line-width';
export const LINE_STYLE_PROPERTY = '--line-style';

export const DEFAULT_LINE_WIDTH = 4;
export const DEFAULT_LINE_DASH: LineDash = 'solid';

/** The `head` a component draws when the prop is missing. */
export const DEFAULT_LINE_HEAD: Record<LineComponentName, LineHead> = { Line: 'none', Arrow: 'end' };

/** Side length of an arrowhead for a stroke width, in pixels. Keep in sync with the CSS in sdk/index.ts. */
export function lineHeadSize(strokeWidth: number): number {
	return strokeWidth * 3 + 8;
}

/** The box height that holds a line and its arrowheads: at least 24px, so thin lines stay easy to grab. */
export function lineBoxHeight(strokeWidth: number): number {
	return Math.max(24, Math.ceil(lineHeadSize(strokeWidth) + 4));
}

export function isLineHead(value: unknown): value is LineHead {
	return typeof value === 'string' && (LINE_HEADS as readonly string[]).includes(value);
}

export function isLineDash(value: unknown): value is LineDash {
	return typeof value === 'string' && (LINE_DASHES as readonly string[]).includes(value);
}

export function isLineComponent(value: unknown): value is LineComponentName {
	return typeof value === 'string' && (LINE_COMPONENTS as readonly string[]).includes(value);
}

/** Parse a stroke width stored as a number or a `<number>px` string. */
export function parseLineWidth(value: unknown): number | undefined {
	if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : undefined;
	if (typeof value !== 'string') return undefined;
	const match = /^\s*(\d+(?:\.\d+)?|\.\d+)(?:px)?\s*$/u.exec(value);
	return match ? Number(match[1]) : undefined;
}
