/**
 * Slide size conversion. A project has one logical canvas (`width` × `height`
 * pixels, origin at the top left). Changing it converts the layout files with
 * one of these policies; see docs/slide-size.md.
 *
 * This module is pure so the conversion can be tested without a project on disk.
 */
import type { LayoutObject, SlideLayout } from './project.js';

/**
 * - `scale`: scale everything uniformly by min(newW / oldW, newH / oldH) and
 *   center free objects in the new canvas.
 * - `keep`: keep coordinates, sizes and styles; objects stay anchored top left.
 */
export type CanvasPolicy = 'scale' | 'keep';

export const CANVAS_POLICIES: readonly CanvasPolicy[] = ['scale', 'keep'];
export const MIN_CANVAS_SIZE = 320;
export const MAX_CANVAS_SIZE = 7680;

/** Size presets offered by the editor. */
export const canvasPresets: { id: string; label: string; width: number; height: number }[] = [
  { id: '16:9', label: '16:9', width: 1920, height: 1080 },
  { id: '4:3', label: '4:3', width: 1440, height: 1080 },
  { id: '16:10', label: '16:10', width: 1920, height: 1200 },
];

export interface CanvasSize {
  width: number;
  height: number;
}

export interface CanvasTransform {
  /** Uniform scale factor for coordinates, sizes and lengths. */
  scale: number;
  /** Added to free objects' x and y after scaling, to center the scaled content. */
  offsetX: number;
  offsetY: number;
}

/**
 * Style properties whose values are lengths in pixels. A number is scaled
 * (React renders it as px); a string has each `<number>px` token scaled and
 * keeps everything else, so `em`, `%`, colors and keywords stay as written.
 * Unitless numbers such as `lineHeight: 1.2`, `fontWeight` and `opacity` are
 * not lengths and are not listed.
 */
export const SCALED_STYLE_PROPERTIES: ReadonlySet<string> = new Set([
  'fontSize', 'letterSpacing', 'wordSpacing', 'textIndent',
  'border', 'borderTop', 'borderRight', 'borderBottom', 'borderLeft',
  'borderWidth', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
  'borderRadius', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius',
  'outline', 'outlineWidth', 'outlineOffset',
  'padding', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'margin', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
  'gap', 'rowGap', 'columnGap',
  'boxShadow', 'textShadow',
  'minWidth', 'maxWidth', 'minHeight', 'maxHeight',
  'textDecorationThickness', 'textUnderlineOffset', 'strokeWidth',
  // Stroke width of the standard Line and Arrow components.
  '--line-width',
]);

/** `lineHeight` is unitless as a number, but a px string is a length. */
const PX_STRING_ONLY_PROPERTIES: ReadonlySet<string> = new Set(['lineHeight']);

/** Top-level Markdown blocks get IDs like this; their positions are offsets from document flow. */
const FLOW_BLOCK_ID = /^md-block-[a-f0-9]{24}$/u;

export function isFlowBlockId(id: string): boolean {
  return FLOW_BLOCK_ID.test(id);
}

export function isCanvasPolicy(value: unknown): value is CanvasPolicy {
  return typeof value === 'string' && (CANVAS_POLICIES as readonly string[]).includes(value);
}

/** True for a whole number of pixels in the supported range. */
export function isCanvasDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= MIN_CANVAS_SIZE && value <= MAX_CANVAS_SIZE;
}

/** How content moves from one canvas size to another under a policy. */
export function canvasTransform(from: CanvasSize, to: CanvasSize, policy: CanvasPolicy): CanvasTransform {
  if (policy === 'keep') return { scale: 1, offsetX: 0, offsetY: 0 };
  const scale = Math.min(to.width / from.width, to.height / from.height);
  return {
    scale,
    offsetX: (to.width - from.width * scale) / 2,
    offsetY: (to.height - from.height * scale) / 2,
  };
}

export function isIdentityTransform(transform: CanvasTransform): boolean {
  return transform.scale === 1 && transform.offsetX === 0 && transform.offsetY === 0;
}

/** Round to two decimal places; used for style lengths and the theme font size. */
export function roundLength(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function roundCoordinate(value: number): number {
  const rounded = Math.round(value);
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Scale one style value if `property` is a length; other values are returned unchanged. */
export function scaleStyleValue(property: string, value: string | number, scale: number): string | number {
  if (scale === 1) return value;
  const scalesNumbers = SCALED_STYLE_PROPERTIES.has(property);
  if (!scalesNumbers && !PX_STRING_ONLY_PROPERTIES.has(property)) return value;
  if (typeof value === 'number') return scalesNumbers ? roundLength(value * scale) : value;
  return value.replace(/(^|[\s,(])(-?(?:\d+\.?\d*|\.\d+))px\b/gu, (_match, before: string, amount: string) =>
    `${before}${roundLength(Number(amount) * scale)}px`);
}

/**
 * Convert one slide layout. Free objects are scaled and centered; Markdown
 * flow blocks (`md-block-…` IDs) keep their place in document flow, so their
 * offsets and sizes are scaled but not centered. Rotation and stacking order
 * do not change. Coordinates and sizes are rounded to whole pixels (sizes to at
 * least 1), style lengths to two decimal places.
 */
export function convertLayout(layout: SlideLayout, transform: CanvasTransform): SlideLayout {
  if (isIdentityTransform(transform)) return layout;
  const { scale } = transform;
  const objects: Record<string, LayoutObject> = {};
  for (const [id, object] of Object.entries(layout.objects)) {
    const flow = isFlowBlockId(id);
    const next: LayoutObject = { ...object };
    if (object.position) {
      next.position = {
        x: roundCoordinate(object.position.x * scale + (flow ? 0 : transform.offsetX)),
        y: roundCoordinate(object.position.y * scale + (flow ? 0 : transform.offsetY)),
      };
    }
    if (object.size) {
      next.size = {
        width: Math.max(1, Math.round(object.size.width * scale)),
        height: Math.max(1, Math.round(object.size.height * scale)),
      };
    }
    if (object.style) {
      next.style = Object.fromEntries(Object.entries(object.style).map(([property, value]) =>
        [property, scaleStyleValue(property, value, scale)]));
    }
    objects[id] = next;
  }
  return { version: 1, objects };
}

/** The theme base font size after scaling, kept within the theme's 8–200 px range. */
export function scaleThemeFontSize(fontSize: number, scale: number): number {
  return Math.min(200, Math.max(8, roundLength(fontSize * scale)));
}

/** A short aspect-ratio label such as `16:9`, `4:3` or `16:10`; other sizes use the reduced ratio. */
export function aspectRatioLabel(width: number, height: number): string {
  for (const preset of canvasPresets) {
    if (Math.abs(width / height - preset.width / preset.height) < 1e-9) return preset.label;
  }
  if (!Number.isInteger(width) || !Number.isInteger(height)) return `${width}:${height}`;
  const gcd = (left: number, right: number): number => right ? gcd(right, left % right) : left;
  const divisor = gcd(width, height) || 1;
  return `${width / divisor}:${height / divisor}`;
}
