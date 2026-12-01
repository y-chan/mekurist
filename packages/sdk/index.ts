import katex from 'katex';
import React from 'react';

/** A React component exposed to MDX by a Mekurist plugin. */
export interface ComponentDefinition<Props extends Record<string, unknown> = Record<string, unknown>> {
	name: string;
	renderer: 'react';
	component: React.ComponentType<Props>;
	/** The component renders its children as editable content and forwards data attributes. */
	editableText?: boolean;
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
}

/** Standard image component; asset URLs are resolved by the shared renderer. */
export function Image({ id, ...props }: ImageProps) {
	return React.createElement('img', {
		...props,
		...(id ? { 'data-object-id': id } : {}),
		'data-mekurist-component': 'Image',
	});
}

export interface ShapeProps extends React.HTMLAttributes<HTMLDivElement> {
	id?: string;
	shape?: 'rectangle' | 'ellipse';
	fill?: string;
}

/** Minimal editable shape component for the first renderer milestone. */
export function Shape({ id, shape = 'rectangle', fill = 'transparent', style, ...props }: ShapeProps) {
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
		defineComponent({ name: 'Image', renderer: 'react', component: Image, defaultSize: { width: 640, height: 360 } }),
		defineComponent({ name: 'Shape', renderer: 'react', component: Shape, defaultSize: { width: 320, height: 180 } }),
		defineComponent({ name: 'Math', renderer: 'react', component: MathFormula }),
	],
});
