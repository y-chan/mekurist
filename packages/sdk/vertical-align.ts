/**
 * Shared vocabulary of vertical text alignment.
 *
 * `verticalAlign` in the slide's layout file places an object's content at the
 * top (the default), middle or bottom of its box. It is rendered as the CSS
 * `align-content` property on the object element itself, which aligns the
 * content of a block container without changing its markup: text runs,
 * `<strong>`, `<br />` and other inline children keep flowing as one paragraph,
 * and the element keeps its object ID and `view-transition-name`. When the
 * content is taller than the box it starts at the top, as with `top`.
 *
 * This module has no dependencies so the editor can import it.
 */

export const VERTICAL_ALIGNS = ['top', 'middle', 'bottom'] as const;

export type VerticalAlign = typeof VERTICAL_ALIGNS[number];

export function isVerticalAlign(value: unknown): value is VerticalAlign {
	return typeof value === 'string' && (VERTICAL_ALIGNS as readonly string[]).includes(value);
}

const ALIGN_CONTENT: Record<VerticalAlign, string | undefined> = {
	top: undefined,
	middle: 'center',
	bottom: 'end',
};

/** The `align-content` value for an alignment, or `undefined` for the default (`top`) and unknown values. */
export function verticalAlignContent(value: unknown): string | undefined {
	return isVerticalAlign(value) ? ALIGN_CONTENT[value] : undefined;
}

