/** A box in logical slide coordinates. */
export type SnapBox = {
	x: number;
	y: number;
	width: number;
	height: number;
};

export type SnapResult = {
	x: number;
	y: number;
	guideX?: number;
	guideY?: number;
};

type Axis = 'x' | 'y';

/**
 * Snap a moving box to peer boxes and the slide's edges and center lines.
 * `threshold` is expressed in the same logical coordinates as the boxes.
 */
export function snapBox(
	moving: SnapBox,
	targets: readonly SnapBox[],
	slide: { width: number; height: number },
	threshold: number,
): SnapResult {
	const result: SnapResult = { x: moving.x, y: moving.y };
	if (!Number.isFinite(threshold) || threshold < 0) return result;

	const snapAxis = (axis: Axis, dimension: number) => {
		const start = axis === 'x' ? moving.x : moving.y;
		const extent = axis === 'x' ? moving.width : moving.height;
		if (!Number.isFinite(start) || !Number.isFinite(extent)) return;

		const movingPoints = [start, start + extent / 2, start + extent];
		const slidePoints = [0, dimension / 2, dimension];
		let bestOffset: number | undefined;
		let bestGuide: number | undefined;

		// Candidate iteration order breaks exact ties consistently: peer boxes in
		// input order, then slide lines; within each box, start/mid/end.
		const consider = (targetPoints: readonly number[]) => {
			for (const targetPoint of targetPoints) {
				if (!Number.isFinite(targetPoint)) continue;
				for (const movingPoint of movingPoints) {
					const offset = targetPoint - movingPoint;
					const distance = Math.abs(offset);
					if (distance <= threshold && (bestOffset === undefined || distance < Math.abs(bestOffset))) {
						bestOffset = offset;
						bestGuide = targetPoint;
					}
				}
			}
		};

		for (const target of targets) {
			const targetStart = axis === 'x' ? target.x : target.y;
			const targetExtent = axis === 'x' ? target.width : target.height;
			if (!Number.isFinite(targetStart) || !Number.isFinite(targetExtent)) continue;
			consider([targetStart, targetStart + targetExtent / 2, targetStart + targetExtent]);
		}
		if (Number.isFinite(dimension)) consider(slidePoints);

		if (bestOffset === undefined || bestGuide === undefined) return;
		if (axis === 'x') {
			result.x += bestOffset;
			result.guideX = bestGuide;
		} else {
			result.y += bestOffset;
			result.guideY = bestGuide;
		}
	};

	snapAxis('x', slide.width);
	snapAxis('y', slide.height);
	return result;
}
