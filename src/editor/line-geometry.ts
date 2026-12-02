/**
 * Geometry of Line and Arrow objects. A line's box spans its length (width) and
 * stroke area (height); the line runs through the vertical center of the box
 * and the box turns by `rotation` degrees (clockwise, as CSS rotates) around
 * its center.
 */

export type Point = { x: number; y: number };
export type LineEnd = 'start' | 'end';
export interface LineBox {
	x: number;
	y: number;
	width: number;
	height: number;
	rotation: number;
}

/** Angle step used while Shift is held, in degrees. */
export const LINE_ANGLE_STEP = 15;
export const MIN_LINE_LENGTH = 4;

const round = (value: number, digits: number) => {
	const factor = 10 ** digits;
	const rounded = Math.round(value * factor) / factor;
	return Object.is(rounded, -0) ? 0 : rounded;
};

/** Normalize an angle to the range (-180, 180]. */
export function normalizeAngle(degrees: number): number {
	const wrapped = ((degrees % 360) + 360) % 360;
	return wrapped > 180 ? wrapped - 360 : wrapped;
}

/** The two endpoints of a line in canvas coordinates. */
export function lineEndpoints(box: LineBox): Record<LineEnd, Point> {
	const radians = (box.rotation * Math.PI) / 180;
	const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	const dx = (Math.cos(radians) * box.width) / 2;
	const dy = (Math.sin(radians) * box.width) / 2;
	return {
		start: { x: center.x - dx, y: center.y - dy },
		end: { x: center.x + dx, y: center.y + dy },
	};
}

/**
 * Move one endpoint to `point` while the other stays where it is. Returns the
 * new box: its width is the length, its rotation the angle, and its height is
 * unchanged. With `snap`, the angle snaps to 15° steps.
 */
export function moveLineEndpoint(box: LineBox, end: LineEnd, point: Point, options: { snap?: boolean } = {}): LineBox {
	const endpoints = lineEndpoints(box);
	const fixed = endpoints[end === 'end' ? 'start' : 'end'];
	// Measure the direction from start to end whichever endpoint moves.
	const from = end === 'end' ? fixed : point;
	const to = end === 'end' ? point : fixed;
	const distance = Math.hypot(to.x - from.x, to.y - from.y);
	let angle = distance > 0 ? (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI : box.rotation;
	if (options.snap) angle = Math.round(angle / LINE_ANGLE_STEP) * LINE_ANGLE_STEP;
	angle = normalizeAngle(angle);
	// Snapping keeps the projected length along the snapped direction.
	const radians = (angle * Math.PI) / 180;
	const direction = { x: Math.cos(radians), y: Math.sin(radians) };
	const projected = options.snap ? (to.x - from.x) * direction.x + (to.y - from.y) * direction.y : distance;
	const length = Math.max(MIN_LINE_LENGTH, projected);
	const start = end === 'end' ? fixed : { x: fixed.x - direction.x * length, y: fixed.y - direction.y * length };
	const center = { x: start.x + (direction.x * length) / 2, y: start.y + (direction.y * length) / 2 };
	const width = round(length, 1);
	return {
		x: round(center.x - width / 2, 1),
		y: round(center.y - box.height / 2, 1),
		width,
		height: box.height,
		rotation: round(angle, 2),
	};
}

/** Change a line's box height while keeping the line itself in place. */
export function resizeLineBox(box: LineBox, height: number): LineBox {
	return { ...box, y: round(box.y + (box.height - height) / 2, 1), height };
}
