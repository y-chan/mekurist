/**
 * Shared vocabulary of image crops.
 *
 * A crop is stored as `crop` in the slide's layout file. It is the visible
 * region of the image as fractions of the image's natural width and height:
 * `{ x, y, width, height }` with `0 <= x`, `0 <= y`, `0 < width`,
 * `0 < height`, `x + width <= 1` and `y + height <= 1`. The region is scaled to
 * fill the object's box (`size`), so resizing the box keeps the same region and
 * changing the slide size needs no conversion.
 *
 * A cropped `Image` renders a frame element that carries the object ID and
 * layout styles, with the `<img>` inside it:
 *
 * ```html
 * <span data-object-id="photo" data-mekurist-component="Image"
 *   style="display:inline-block;overflow:hidden;…;--mekurist-crop-x:0.1;…">
 *   <img src="…" alt="…" style="display:block;width:calc(100% / var(--mekurist-crop-width));…">
 * </span>
 * ```
 *
 * The crop is passed to the frame as CSS custom properties, so the editor can
 * change it with styles alone. This module has no dependencies so the editor
 * can import it.
 */

export interface ImageCrop {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Rounding slack when checking that a region stays inside the image. */
const EPSILON = 1e-6;

/** Decimal places kept when the editor writes a crop. */
export const CROP_DIGITS = 4;

export const CROP_X_PROPERTY = '--mekurist-crop-x';
export const CROP_Y_PROPERTY = '--mekurist-crop-y';
export const CROP_WIDTH_PROPERTY = '--mekurist-crop-width';
export const CROP_HEIGHT_PROPERTY = '--mekurist-crop-height';
export const CROP_PROPERTIES = [CROP_X_PROPERTY, CROP_Y_PROPERTY, CROP_WIDTH_PROPERTY, CROP_HEIGHT_PROPERTY] as const;

/** `<img>` attributes that stay on the image when a cropped Image wraps it in a frame. */
export const IMAGE_ONLY_ATTRIBUTES: readonly string[] = [
	'src', 'srcset', 'sizes', 'alt', 'crossorigin', 'decoding', 'loading', 'referrerpolicy',
	'usemap', 'ismap', 'fetchpriority', 'width', 'height',
];

/** Inline styles of the frame element; layout styles override `display`. */
export const CROP_FRAME_STYLE = { display: 'inline-block' } as const;
/** Applied after the layout styles so the frame always clips the image. */
export const CROP_FRAME_CLIP_STYLE = { overflow: 'hidden' } as const;

/**
 * Inline styles of the `<img>` inside a cropped frame. The image is
 * `1 / width` times the frame wide and `1 / height` times as tall, and shifted
 * by `x` and `y` of its own size, so the region exactly fills the frame.
 */
export const CROPPED_IMAGE_STYLE = {
	display: 'block',
	maxWidth: 'none',
	maxHeight: 'none',
	width: `calc(100% / var(${CROP_WIDTH_PROPERTY}))`,
	height: `calc(100% / var(${CROP_HEIGHT_PROPERTY}))`,
	transform: `translate(calc(var(${CROP_X_PROPERTY}) * -100%), calc(var(${CROP_Y_PROPERTY}) * -100%))`,
	objectFit: 'fill',
} as const;

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** True for a region inside the image with a positive width and height. */
export function isImageCrop(value: unknown): value is ImageCrop {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const { x, y, width, height } = value as Record<string, unknown>;
	if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(width) || !isFiniteNumber(height)) return false;
	return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 1 + EPSILON && y + height <= 1 + EPSILON;
}

/** True when the region is the whole image. */
export function isFullCrop(crop: ImageCrop): boolean {
	return crop.x <= EPSILON && crop.y <= EPSILON && crop.width >= 1 - EPSILON && crop.height >= 1 - EPSILON;
}

/** True when two regions are the same within the precision the editor writes. */
export function sameCrop(left: ImageCrop | undefined, right: ImageCrop | undefined): boolean {
	if (!left || !right) return !left && !right;
	const slack = 0.5 * 10 ** -CROP_DIGITS + EPSILON;
	return Math.abs(left.x - right.x) <= slack && Math.abs(left.y - right.y) <= slack &&
		Math.abs(left.width - right.width) <= slack && Math.abs(left.height - right.height) <= slack;
}

/**
 * The crop a renderer applies to a layout entry: only a valid region on an
 * object with a size, because the region is scaled to fill that size.
 */
export function effectiveCrop(object: { size?: unknown; crop?: unknown } | undefined): ImageCrop | undefined {
	return object?.size && isImageCrop(object.crop) ? object.crop : undefined;
}

/** The custom properties that pass a crop to the frame element. */
export function cropVariables(crop: ImageCrop): Record<string, string> {
	return {
		[CROP_X_PROPERTY]: String(crop.x),
		[CROP_Y_PROPERTY]: String(crop.y),
		[CROP_WIDTH_PROPERTY]: String(crop.width),
		[CROP_HEIGHT_PROPERTY]: String(crop.height),
	};
}
