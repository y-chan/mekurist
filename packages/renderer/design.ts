/**
 * Theme presets, slide layouts and master templates shared by the renderer and the editor.
 * See docs/theme-master-layout.md. This module has no Node-only imports so the browser can use it.
 */

export type MasterElement = 'header' | 'footer' | 'pageNumber' | 'logo';

export const masterElements: readonly MasterElement[] = ['header', 'footer', 'pageNumber', 'logo'];

export type ThemePreset = 'default' | 'dark' | 'paper';

export interface ThemeSettings {
	/** A built-in theme: `default`, `dark` or `paper`. An unknown name falls back to `default`. */
	preset?: string;
	background?: string;
	foreground?: string;
	accent?: string;
	muted?: string;
	fontFamily?: string;
	headingFontFamily?: string;
	/** Base font size in pixels, 8–200. */
	fontSize?: number;
}

export type ResolvedTheme = Required<Omit<ThemeSettings, 'preset'>>;

export interface MasterSettings {
	author?: string;
	affiliation?: string;
	date?: string;
	header?: string;
	footer?: string;
	pageNumber?: string;
	/** Project asset path under public/, such as `assets/images/logo.svg`. */
	logo?: string;
}

const sansFontFamily = "Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
const serifFontFamily = "'Iowan Old Style', 'Palatino Linotype', Palatino, 'Book Antiqua', Georgia, 'Times New Roman', serif";

export const themePresets: Record<ThemePreset, { label: string; values: ResolvedTheme }> = {
	default: {
		label: 'Default',
		values: {
			background: '#fff',
			foreground: '#172033',
			accent: '#2563eb',
			muted: '#475569',
			fontFamily: sansFontFamily,
			headingFontFamily: sansFontFamily,
			fontSize: 28,
		},
	},
	dark: {
		label: 'Dark',
		values: {
			background: '#0f172a',
			foreground: '#e2e8f0',
			accent: '#60a5fa',
			muted: '#94a3b8',
			fontFamily: sansFontFamily,
			headingFontFamily: sansFontFamily,
			fontSize: 28,
		},
	},
	paper: {
		label: 'Paper',
		values: {
			background: '#fbf7ef',
			foreground: '#2b2118',
			accent: '#9a3412',
			muted: '#6b5d4f',
			fontFamily: serifFontFamily,
			headingFontFamily: serifFontFamily,
			fontSize: 28,
		},
	},
};

export const slideLayouts: { id: string; label: string; hide: MasterElement[] }[] = [
	{ id: 'default', label: 'Default', hide: [] },
	{ id: 'title', label: 'Title', hide: ['header', 'pageNumber'] },
	{ id: 'section', label: 'Section', hide: ['header'] },
	{ id: 'two-column', label: 'Two columns', hide: [] },
	{ id: 'image', label: 'Image', hide: [] },
	{ id: 'blank', label: 'Blank', hide: ['header', 'footer', 'pageNumber', 'logo'] },
];

const layoutNamePattern = /^[a-z0-9-]+$/;

/** The layout name written to `data-layout`: the given name when it is well formed, otherwise `default`. */
export function layoutName(layout?: string): string {
	return layout && layoutNamePattern.test(layout) ? layout : 'default';
}

/** True for a color or font list that can be written into a style attribute (see the theme rules in the docs). */
export function isSafeCssValue(value: unknown): value is string {
	return typeof value === 'string' && value.trim() !== '' && value.length <= 200 && !/[;{}<>"]|\/\*|\*\//.test(value);
}

function isThemePreset(value: unknown): value is ThemePreset {
	return typeof value === 'string' && Object.hasOwn(themePresets, value);
}

/**
 * Effective theme values: the preset (default when missing or unknown) with the theme's own fields on top.
 * Invalid overrides are ignored. Without its own heading font, a preset whose headings share the body font
 * keeps doing so when only `fontFamily` is overridden.
 */
export function resolveTheme(theme?: ThemeSettings): ResolvedTheme {
	const preset = themePresets[isThemePreset(theme?.preset) ? theme.preset : 'default'].values;
	const pick = (key: 'background' | 'foreground' | 'accent' | 'muted' | 'fontFamily') => {
		const value = theme?.[key];
		return isSafeCssValue(value) ? value.trim() : preset[key];
	};
	const fontFamily = pick('fontFamily');
	const heading = theme?.headingFontFamily;
	const headingFontFamily = isSafeCssValue(heading)
		? heading.trim()
		: preset.headingFontFamily === preset.fontFamily ? fontFamily : preset.headingFontFamily;
	const size = theme?.fontSize;
	const fontSize = typeof size === 'number' && Number.isFinite(size) && size >= 8 && size <= 200
		? size
		: preset.fontSize;
	return {
		background: pick('background'),
		foreground: pick('foreground'),
		accent: pick('accent'),
		muted: pick('muted'),
		fontFamily,
		headingFontFamily,
		fontSize,
	};
}

/** Replace `{name}` placeholders with the given values in one pass. Unknown placeholders are left as written. */
export function fillMasterTemplate(template: string, values: Record<string, string>): string {
	return template.replace(/\{([A-Za-z]+)\}/g, (match, name: string) => Object.hasOwn(values, name) ? values[name] : match);
}

/**
 * Master elements hidden on a slide: the layout's defaults plus `hide`, minus `show`.
 * Unknown element names are ignored.
 */
export function hiddenMasterElements(layout?: string, hide?: readonly string[], show?: readonly string[]): Set<MasterElement> {
	const defaults = slideLayouts.find((candidate) => candidate.id === layoutName(layout))?.hide ?? [];
	const hidden = new Set<MasterElement>(defaults);
	for (const element of hide ?? []) if (isMasterElement(element)) hidden.add(element);
	for (const element of show ?? []) if (isMasterElement(element)) hidden.delete(element);
	return hidden;
}

function isMasterElement(value: string): value is MasterElement {
	return (masterElements as readonly string[]).includes(value);
}
