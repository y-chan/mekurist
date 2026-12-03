import katex from 'katex';
import React from 'react';
import {
	DEFAULT_LINE_DASH,
	DEFAULT_LINE_HEAD,
	DEFAULT_LINE_WIDTH,
	isLineHead,
	lineBoxHeight,
	lineHeadSize,
	LINE_STYLE_PROPERTY,
	LINE_WIDTH_PROPERTY,
	type LineComponentName,
	type LineHead,
} from './line.js';
import {
	CROP_FRAME_CLIP_STYLE,
	CROP_FRAME_STYLE,
	CROPPED_IMAGE_STYLE,
	cropVariables,
	isImageCrop,
	type ImageCrop,
} from './crop.js';

export * from './line.js';
export * from './crop.js';
export * from './vertical-align.js';

/** A React component exposed to MDX by a Mekurist plugin. */
export interface ComponentDefinition<Props extends Record<string, unknown> = Record<string, unknown>> {
	name: string;
	renderer: 'react';
	component: React.ComponentType<Props>;
	/** The component renders its children as editable content and forwards data attributes. */
	editableText?: boolean;
	/** The component takes the layout's `crop` region as a `crop` prop; see crop.ts. */
	crop?: boolean;
	defaultSize?: { width: number; height: number };
	props?: Record<string, unknown>;
}

export interface PluginDefinition {
	id: string;
	name: string;
	version: string;
	components: ComponentDefinition[];
}

export function defineComponent<Props extends Record<string, unknown>>(
	definition: ComponentDefinition<Props>,
): ComponentDefinition<Props> {
	return definition;
}

export function definePlugin<Plugin extends PluginDefinition>(plugin: Plugin): Plugin {
	return plugin;
}

/** The project configuration exported by default from `mekurist.config.ts`. */
export interface MekuristConfig {
	/** Plugins whose components can be used in MDX slides. */
	plugins?: PluginDefinition[];
}

export function defineConfig(config: MekuristConfig): MekuristConfig {
	return config;
}

export interface TextProps extends React.HTMLAttributes<HTMLElement> {
	id?: string;
	as?: keyof React.JSX.IntrinsicElements;
	children?: React.ReactNode;
}

/** Standard text block. Its content remains ordinary Markdown/MDX children. */
export function Text({ id, as = 'div', children, ...props }: TextProps) {
	return React.createElement(as, {
		...props,
		...(id ? { 'data-object-id': id } : {}),
		'data-mekurist-component': 'Text',
	}, children);
}

export interface ImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
	id?: string;
	/** Visible region as fractions of the natural size, from the layout file. */
	crop?: ImageCrop;
}

/** Props that belong to the `<img>` when a cropped image is wrapped in a frame. */
const imageOnlyProps = new Set([
	'src', 'srcSet', 'sizes', 'alt', 'crossOrigin', 'decoding', 'loading', 'referrerPolicy',
	'useMap', 'isMap', 'fetchPriority', 'width', 'height',
]);

/**
 * Standard image component; asset URLs are resolved by the shared renderer.
 * Without a crop it renders a plain `<img>`. With one, a frame element carries
 * the object ID, the layout styles and the crop, and clips the `<img>` inside.
 */
export function Image({ id, crop, ...props }: ImageProps) {
	const objectProps = {
		...(id ? { 'data-object-id': id } : {}),
		'data-mekurist-component': 'Image',
	};
	if (!isImageCrop(crop)) return React.createElement('img', { ...props, ...objectProps });
	const frameProps: Record<string, unknown> = {};
	const imageProps: Record<string, unknown> = {};
	for (const [name, value] of Object.entries(props)) {
		(imageOnlyProps.has(name) ? imageProps : frameProps)[name] = value;
	}
	return React.createElement('span', {
		...frameProps,
		...objectProps,
		style: {
			...CROP_FRAME_STYLE,
			...props.style,
			...CROP_FRAME_CLIP_STYLE,
			...cropVariables(crop),
		} as React.CSSProperties,
	}, React.createElement('img', { ...imageProps, style: CROPPED_IMAGE_STYLE }));
}

export interface ShapeProps extends React.HTMLAttributes<HTMLDivElement> {
	id?: string;
	shape?: 'rectangle' | 'ellipse';
	fill?: string;
}

/** Minimal editable shape component for the first renderer milestone. */
export function Shape({ id, shape = 'rectangle', fill = 'transparent', style, ...props }: ShapeProps): React.ReactElement {
	return React.createElement('div', {
		...props,
		...(id ? { 'data-object-id': id } : {}),
		'data-mekurist-component': 'Shape',
		'aria-hidden': props['aria-label'] ? undefined : true,
		style: {
			boxSizing: 'border-box',
			background: fill,
			border: '2px solid currentColor',
			borderRadius: shape === 'ellipse' ? '50%' : 0,
			...style,
		},
	});
}

export interface LineProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
	id?: string;
	/** Which ends get an arrowhead. `Line` defaults to `none`, `Arrow` to `end`. */
	head?: LineHead;
}

const headSize = 'var(--line-head-size)';
const lineWidth = `var(${LINE_WIDTH_PROPERTY}, ${DEFAULT_LINE_WIDTH}px)`;

function arrowhead(end: 'start' | 'end') {
	return React.createElement('svg', {
		key: end,
		'data-line-part': `head-${end}`,
		viewBox: '0 0 10 10',
		preserveAspectRatio: 'none',
		focusable: 'false',
		style: {
			position: 'absolute',
			top: '50%',
			[end === 'end' ? 'right' : 'left']: 0,
			width: headSize,
			height: headSize,
			overflow: 'visible',
			transform: end === 'end' ? 'translateY(-50%)' : 'translateY(-50%) scaleX(-1)',
		},
	}, React.createElement('path', { d: 'M0 0L10 5L0 10Z', fill: 'currentColor' }));
}

function lineComponent(name: LineComponentName) {
	function LineComponent({ id, head, style, ...props }: LineProps) {
		const heads = isLineHead(head) ? head : DEFAULT_LINE_HEAD[name];
		const start = heads === 'start' || heads === 'both';
		const end = heads === 'end' || heads === 'both';
		const merged: Record<string, unknown> = {
			boxSizing: 'border-box',
			position: 'relative',
			width: 320,
			height: lineBoxHeight(DEFAULT_LINE_WIDTH),
			...style,
			// Derived from the stroke width, so the editor can change the width with CSS alone.
			'--line-head-size': `calc(${lineWidth} * ${lineHeadSize(1) - lineHeadSize(0)} + ${lineHeadSize(0)}px)`,
		};
		// A number in layout styles means pixels, as the editor applies it.
		const width = merged[LINE_WIDTH_PROPERTY];
		if (typeof width === 'number') merged[LINE_WIDTH_PROPERTY] = `${width}px`;
		const inset = `calc(${headSize} / 2)`;
		return React.createElement('div', {
			...props,
			...(id ? { 'data-object-id': id } : {}),
			'data-mekurist-component': name,
			'data-line-head': heads,
			role: props['aria-label'] ? 'img' : undefined,
			'aria-hidden': props['aria-label'] ? undefined : true,
			style: merged as React.CSSProperties,
		}, [
			React.createElement('span', {
				key: 'shaft',
				'data-line-part': 'shaft',
				style: {
					position: 'absolute',
					left: start ? inset : 0,
					right: end ? inset : 0,
					top: `calc(50% - ${lineWidth} / 2)`,
					borderTop: `${lineWidth} var(${LINE_STYLE_PROPERTY}, ${DEFAULT_LINE_DASH}) currentColor`,
				},
			}),
			...(start ? [arrowhead('start')] : []),
			...(end ? [arrowhead('end')] : []),
		]);
	}
	LineComponent.displayName = name;
	return LineComponent;
}

/**
 * A straight line. Its box spans the length (width) and the stroke area (height);
 * the line runs through the vertical center and `rotation` sets its angle.
 */
export const Line = lineComponent('Line');

/** A line with an arrowhead at the end by default. */
export const Arrow = lineComponent('Arrow');

export interface MathProps extends React.HTMLAttributes<HTMLDivElement> {
	tex?: string;
	displayMode?: boolean;
}

/** A positioned LaTeX formula with accessible MathML in its rendered output. */
export function MathFormula({ id, tex = '', displayMode = true, ...props }: MathProps) {
	return React.createElement('div', {
		...props,
		...(id ? { 'data-object-id': id } : {}),
		'data-mekurist-component': 'Math',
		dangerouslySetInnerHTML: {
			__html: katex.renderToString(tex, { displayMode, throwOnError: false, trust: false }),
		},
	});
}

export const standardPlugin = definePlugin({
	id: 'mekurist-standard',
	name: 'Mekurist Standard Components',
	version: '0.1.0',
	components: [
		defineComponent({ name: 'Text', renderer: 'react', component: Text, editableText: true }),
		defineComponent({ name: 'Image', renderer: 'react', component: Image, crop: true, defaultSize: { width: 640, height: 360 } }),
		defineComponent({ name: 'Shape', renderer: 'react', component: Shape, defaultSize: { width: 320, height: 180 } }),
		defineComponent({ name: 'Math', renderer: 'react', component: MathFormula }),
		defineComponent({ name: 'Line', renderer: 'react', component: Line, defaultSize: { width: 480, height: lineBoxHeight(DEFAULT_LINE_WIDTH) } }),
		defineComponent({ name: 'Arrow', renderer: 'react', component: Arrow, defaultSize: { width: 480, height: lineBoxHeight(DEFAULT_LINE_WIDTH) } }),
	],
});
