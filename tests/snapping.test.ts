import { describe, expect, it } from 'vitest';
import { snapBox, type SnapBox } from '../src/editor/snapping';

const slide = { width: 1000, height: 800 };

describe('snapBox', () => {
	it('aligns horizontal and vertical box features independently to peers', () => {
		const moving: SnapBox = { x: 10, y: 20, width: 20, height: 10 };
		const targets = [{ x: 36, y: 23, width: 20, height: 10 }];

		expect(snapBox(moving, targets, slide, 6)).toEqual({
			x: 16,
			y: 18,
			guideX: 36,
			guideY: 23,
		});
	});

	it('snaps to slide edges and center lines', () => {
		const edgeSnap = snapBox(
			{ x: 4, y: 400, width: 30, height: 10 },
			[],
			slide,
			5,
		);
		expect(edgeSnap).toEqual({ x: 0, y: 400, guideX: 0, guideY: 400 });

		const centerSnap = snapBox(
			{ x: 493, y: 392, width: 20, height: 10 },
			[],
			slide,
			5,
		);
		expect(centerSnap).toEqual({ x: 490, y: 390, guideX: 500, guideY: 400 });
	});

	it('chooses the closest alignment within the threshold', () => {
		const moving = { x: 100, y: 100, width: 20, height: 20 };
		const targets = [
			{ x: 107, y: 0, width: 20, height: 20 },
			{ x: 115, y: 0, width: 20, height: 20 },
		];

		expect(snapBox(moving, targets, slide, 5)).toEqual({ x: 97, y: 100, guideX: 107 });
	});

	it('uses a stable candidate priority for equal-distance ties', () => {
		const moving = { x: 100, y: 100, width: 20, height: 20 };
		const targets = [
			{ x: 107, y: 0, width: 20, height: 20 },
			{ x: 113, y: 0, width: 20, height: 20 },
		];

		expect(snapBox(moving, targets, slide, 3)).toEqual({ x: 97, y: 100, guideX: 107 });
	});

	it('leaves the box unchanged when no alignment is close enough', () => {
		const moving = { x: 100, y: 100, width: 20, height: 20 };
		const targets = [{ x: 130, y: 140, width: 20, height: 20 }];

		expect(snapBox(moving, targets, slide, 4)).toEqual({ x: 100, y: 100 });
	});
});
