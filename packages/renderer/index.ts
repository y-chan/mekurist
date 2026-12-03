import { evaluate } from '@mdx-js/mdx';
import matter from 'gray-matter';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as jsxRuntime from 'react/jsx-runtime';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import {
	effectiveCrop,
	standardPlugin,
	verticalAlignContent,
	type ComponentDefinition,
	type ImageCrop,
	type PluginDefinition,
	type VerticalAlign,
} from '../sdk/index.js';
import { markMarkdownTargets } from '../core/markdown-text.js';
import {
	fillMasterTemplate,
	hiddenMasterElements,
	isSafeCssValue,
	layoutName,
	resolveTheme,
	type MasterSettings,
	type ThemeSettings,
} from './design.js';

export * from './design.js';

export interface RenderObjectLayout {
	position?: { x: number; y: number };
	size?: { width: number; height: number };
	rotation?: number;
	zIndex?: number;
	/** Visible region of an image as fractions of its natural size; see packages/sdk/crop.ts. */
	crop?: ImageCrop;
	/** Places the content at the top, middle or bottom of the box; see packages/sdk/vertical-align.ts. */
	verticalAlign?: VerticalAlign;
	style?: Record<string, string | number>;
}

export interface RenderSlide {
	id: string;
	title?: string;
	source: string;
	format?: 'md' | 'mdx';
	editableMarkdown?: boolean;
	assetRoot?: 'project' | 'slides';
	transition?: 'none' | 'fade' | 'magic-move' | 'text-only';
	layout?: { version?: number; objects?: Record<string, RenderObjectLayout> };
	/** Layout name such as `title` or `two-column` (see design.ts `slideLayouts`). */
	slideLayout?: string;
	/** Starts a section; later slides inherit it in the `{section}` master placeholder. */
	section?: string;
	/** CSS color replacing the theme background on this slide. */
	background?: string;
	/** Master elements to hide on this slide. */
	hide?: readonly string[];
	/** Master elements to show even when the layout hides them. */
	show?: readonly string[];
	/** Left out of the presentation: not counted in `{page}` and `{total}`, and drawn without a page number. */
	skip?: boolean;
}

export interface RenderProject {
	title?: string;
	width: number;
	height: number;
	slides?: RenderSlide[];
	theme?: ThemeSettings;
	master?: MasterSettings;
}

export interface RendererConfig {
	plugins?: PluginDefinition[];
}

/**
 * The default renderer registry is shared by the editor preview and static presenter.
 * Apps can pass additional local plugins as the optional fourth argument to renderSlide.
 */
export const defaultRendererConfig: RendererConfig = {
	plugins: [],
};

const componentRegistry = (plugins: PluginDefinition[]) => {
	const registry = new Map<string, ComponentDefinition>();
	for (const plugin of [standardPlugin, ...plugins]) {
		for (const definition of plugin.components) {
			if (registry.has(definition.name)) {
				throw new Error(`Duplicate MDX component registration: ${definition.name}`);
			}
			registry.set(definition.name, definition);
		}
	}
	return registry;
};

function safeName(value: string): string {
	const encoded = Array.from(value, (character) => character.codePointAt(0)!.toString(16)).join('-');
	return `mkobj-${encoded || 'empty'}`;
}

function getManagedStyle(id: string | undefined, layout: RenderSlide['layout'], preserveFlow = false): React.CSSProperties {
	const objects = layout?.objects;
	const object = id && objects && Object.hasOwn(objects, id) ? objects[id] : undefined;
	const style: React.CSSProperties = { ...object?.style };
	if (object?.position) {
		style.position = preserveFlow ? 'relative' : 'absolute';
		style.left = object.position.x;
		style.top = object.position.y;
	}
	if (object?.size) {
		style.width = object.size.width;
		style.height = object.size.height;
	}
	if (object?.rotation !== undefined) {
		style.transform = `rotate(${object.rotation}deg)`;
	}
	if (object?.zIndex !== undefined) style.zIndex = object.zIndex;
	const alignContent = verticalAlignContent(object?.verticalAlign);
	if (alignContent) style.alignContent = alignContent;
	return style;
}

function objectIdOf(props: Record<string, unknown>): string | undefined {
	return typeof props.id === 'string' && props.id.trim()
		? props.id
		: typeof props['data-object-id'] === 'string' && props['data-object-id'].trim()
			? props['data-object-id']
			: undefined;
}

/** The layout's crop for a component that supports one; it replaces any `crop` prop in the source. */
function applyCrop(props: Record<string, unknown>, layout: RenderSlide['layout']): void {
	const id = objectIdOf(props);
	const objects = layout?.objects;
	const crop = id && objects && Object.hasOwn(objects, id) ? effectiveCrop(objects[id]) : undefined;
	if (crop) props.crop = crop;
	else delete props.crop;
}

function applyManagedProps(
	props: Record<string, unknown>,
	layout: RenderSlide['layout'],
): Record<string, unknown> {
	const id = objectIdOf(props);
	if (!id) return props;
	const incomingStyle = typeof props.style === 'object' && props.style !== null
		? props.style as React.CSSProperties
		: {};
	const managedStyle = getManagedStyle(id, layout);
	const combinedStyle: React.CSSProperties = {
		...incomingStyle,
		...managedStyle,
		viewTransitionName: safeName(id),
	};
	return {
		...props,
		'data-object-id': id,
		style: combinedStyle,
	};
}

const protocolPattern = /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i;

/** Resolve project-relative asset references against the deployed site base path. */
export function resolveAssetUrl(value: string, base = '/', assetRoot: 'project' | 'slides' = 'slides'): string {
	if (!value || protocolPattern.test(value)) return value;
	const basePath = `/${base}`.replace(/\/{2,}/g, '/').replace(/\/$/, '');
	const sourceDirectory = assetRoot === 'project' ? '/' : '/slides/';
	const parsed = new URL(value, `https://mekurist.invalid${sourceDirectory}`);
	const projectPath = parsed.pathname.slice(1);
	const normalized = projectPath.split('/').filter((part) => part && part !== '.').join('/');
	const encodedPath = normalized.split('/').map((part) => encodeURIComponent(decodeURIComponentSafe(part))).join('/');
	return `${basePath}/${encodedPath}${parsed.search}${parsed.hash}` || '/';
}

interface MdxNode {
	type?: string;
	name?: string;
	attributes?: Array<{ type?: string; name?: string; value?: unknown }>;
	children?: MdxNode[];
}

function validateObjectIds(componentNames: Set<string>, slideId: string) {
	return function uniqueObjectIdsPlugin() {
		return function visit(tree: MdxNode) {
			const ids = new Set<string>();
			const visitNode = (node: MdxNode) => {
				if ((node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') &&
					node.name && componentNames.has(node.name)) {
					for (const attribute of node.attributes ?? []) {
						if (attribute.type === 'mdxJsxAttribute' && (attribute.name === 'id' || attribute.name === 'data-object-id')) {
							if (typeof attribute.value !== 'string' || !attribute.value.trim()) {
								throw new Error(`Object id on <${node.name}> in slide "${slideId}" must be a non-empty string literal.`);
							}
							if (ids.has(attribute.value)) {
								throw new Error(`Duplicate object id "${attribute.value}" in slide "${slideId}".`);
							}
							ids.add(attribute.value);
						}
					}
				}
				for (const child of node.children ?? []) visitNode(child);
			};
			visitNode(tree);
		};
	};
}

function decodeURIComponentSafe(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function renderError(slide: RenderSlide, error: unknown): Error {
	const detail = error instanceof Error ? error.message : String(error);
	const wrapped = new Error(`Could not render slide "${slide.id}": ${detail}`);
	if (error instanceof Error && error.stack) wrapped.stack = `${wrapped.message}\n${error.stack}`;
	return wrapped;
}

/** Compile trusted Markdown/MDX and render the same static HTML used by edit and present modes. */
export async function renderSlide(
	project: RenderProject,
	slide: RenderSlide,
	base = '/',
	config: RendererConfig = defaultRendererConfig,
): Promise<string> {
	try {
		const parsed = matter(slide.source);
		const registry = componentRegistry(config.plugins ?? []);
		const componentNames = new Set(registry.keys());
		const mdxComponents: Record<string, React.ComponentType<Record<string, unknown>>> = {};

		for (const [name, { component: Component, editableText, crop }] of registry) {
			mdxComponents[name] = (props) => {
				const cleanProps = { ...props };
				if (typeof cleanProps.src === 'string') cleanProps.src = resolveAssetUrl(cleanProps.src, base, slide.assetRoot);
				if (editableText) cleanProps['data-editable-text'] = 'true';
				if (crop) applyCrop(cleanProps, slide.layout);
				return React.createElement(Component, applyManagedProps(cleanProps, slide.layout));
			};
		}

		// Resolve links and images in ordinary Markdown while preserving document flow.
		for (const tag of [
			'a', 'blockquote', 'br', 'code', 'del', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
			'hr', 'img', 'li', 'ol', 'p', 'pre', 's', 'strong', 'sub', 'sup', 'table', 'tbody',
			'td', 'th', 'thead', 'tr', 'ul',
		]) {
			mdxComponents[tag] = (props) => {
				const cleanProps = { ...props };
				if (typeof cleanProps.src === 'string') cleanProps.src = resolveAssetUrl(cleanProps.src, base, slide.assetRoot);
				if (typeof cleanProps.href === 'string') cleanProps.href = resolveAssetUrl(cleanProps.href, base, slide.assetRoot);
				const id = cleanProps['data-object-id'];
				if (typeof id === 'string' && cleanProps['data-markdown-placement']) {
					const style = getManagedStyle(id, slide.layout, true);
					if (cleanProps['data-markdown-placement'] === 'anchored') style.viewTransitionName = safeName(id);
					cleanProps.style = style;
				}
				return React.createElement(tag, cleanProps);
			};
		}

		const remarkPlugins = slide.format === 'md'
			? [remarkGfm, remarkMath, markMarkdownTargets(slide.id)]
			: [
				remarkGfm,
				remarkMath,
				validateObjectIds(componentNames, slide.id),
				...(slide.editableMarkdown ? [markMarkdownTargets(slide.id)] : []),
			];
		const { default: Content } = await evaluate(parsed.content, {
			...jsxRuntime,
			format: slide.format ?? 'mdx',
			remarkPlugins,
			rehypePlugins: [[rehypeKatex, { trust: false }]],
		});
		const body = renderToStaticMarkup(React.createElement(Content, { components: mdxComponents }));
		const title = slide.title ?? (typeof parsed.data.title === 'string' ? parsed.data.title : '');
		const theme = resolveTheme(project.theme);
		const canvasStyle = {
			width: project.width,
			height: project.height,
			'--slide-width': `${project.width}px`,
			'--slide-height': `${project.height}px`,
			'--slide-background': isSafeCssValue(slide.background) ? slide.background.trim() : theme.background,
			'--slide-foreground': theme.foreground,
			'--slide-accent': theme.accent,
			'--slide-muted': theme.muted,
			'--slide-font-family': theme.fontFamily,
			'--slide-heading-font-family': theme.headingFontFamily,
			'--slide-font-size': `${theme.fontSize}px`,
		} as React.CSSProperties & Record<string, string | number>;
		const layout = escapeHtml(layoutName(slide.slideLayout));
		const master = renderMaster(project, slide, title, base);
		return `<div class="slide-canvas" data-slide-id="${escapeHtml(slide.id)}" data-slide-title="${escapeHtml(title)}" data-layout="${layout}" style="${escapeHtml(styleToString(canvasStyle))}"><div class="slide-content" data-layout="${layout}">${body}</div>${master}</div>`;
	} catch (error) {
		throw renderError(slide, error);
	}
}

function hasText(value: string | undefined): value is string {
	return typeof value === 'string' && value.trim() !== '';
}

/** The header, footer, page number and logo drawn over a slide, or an empty string when none is visible. */
function renderMaster(project: RenderProject, slide: RenderSlide, slideTitle: string, base: string): string {
	const master = project.master;
	if (!master) return '';
	const hidden = hiddenMasterElements(slide.slideLayout, slide.hide, slide.show);
	const slides = project.slides ?? [];
	const index = slides.findIndex((candidate) => candidate.id === slide.id);
	let section = '';
	if (index === -1) {
		if (hasText(slide.section)) section = slide.section;
	} else {
		for (let position = index; position >= 0; position -= 1) {
			const candidate = position === index ? slide.section : slides[position].section;
			if (hasText(candidate)) {
				section = candidate;
				break;
			}
		}
	}
	// Page numbers count presented slides only; a skipped slide has no page of its own.
	const presented = slides.filter((candidate) => !candidate.skip);
	const values: Record<string, string> = {
		title: project.title ?? '',
		slide: slideTitle,
		author: master.author ?? '',
		affiliation: master.affiliation ?? '',
		date: master.date ?? '',
		section,
		page: slide.skip ? '' : String(index === -1 ? 1 : slides.slice(0, index).filter((candidate) => !candidate.skip).length + 1),
		total: String(index === -1 ? (slide.skip ? 0 : 1) : presented.length),
	};
	const text = (element: 'header' | 'footer' | 'pageNumber') => {
		const template = master[element];
		if (!hasText(template) || hidden.has(element) || (element === 'pageNumber' && slide.skip)) return '';
		const filled = fillMasterTemplate(template, values);
		return filled.trim() === '' ? '' : filled;
	};
	const header = text('header');
	const footer = text('footer');
	const page = text('pageNumber');
	const logo = hasText(master.logo) && !hidden.has('logo') ? resolveAssetUrl(master.logo.trim(), base, 'project') : '';

	let html = '';
	if (header) html += `<header class="slide-master-header">${escapeHtml(header)}</header>`;
	if (footer || page) {
		html += '<footer class="slide-master-footer">';
		if (footer) html += `<span class="slide-master-footer-text">${escapeHtml(footer)}</span>`;
		if (page) html += `<span class="slide-master-page">${escapeHtml(page)}</span>`;
		html += '</footer>';
	}
	if (logo) html += `<img class="slide-master-logo" src="${escapeHtml(logo)}" alt=""/>`;
	return html ? `<div class="slide-master">${html}</div>` : '';
}

function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (character) => ({
		'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
	}[character]!));
}

function cssPropertyName(value: string): string {
	return value.replace(/[A-Z]/g, (character) => `-${character.toLowerCase()}`);
}

function styleToString(style: React.CSSProperties): string {
	return Object.entries(style)
		.filter(([, value]) => value !== undefined && value !== null)
		.map(([key, value]) => `${key.startsWith('--') ? key : cssPropertyName(key)}:${typeof value === 'number' && value !== 0 ? `${value}px` : String(value)}`)
		.join(';');
}
