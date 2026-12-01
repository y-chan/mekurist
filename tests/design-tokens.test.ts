import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

/**
 * Guards the UI design system described in docs/design-system.md.
 * Component styles must use the --ui-* tokens from src/styles/tokens.css.
 */

const repo = fileURLToPath(new URL('../', import.meta.url));
const tokensFile = 'src/styles/tokens.css';
// Slides have their own theme (--slide-* variables) and are outside the UI design system.
const excludedFiles = new Set([tokensFile, 'src/styles/slides.css']);

const namedColors = new Set(
	('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood ' +
		'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray ' +
		'darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen ' +
		'darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue ' +
		'firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew ' +
		'hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan ' +
		'lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ' +
		'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue ' +
		'mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred ' +
		'midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid ' +
		'palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple ' +
		'rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue ' +
		'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white ' +
		'whitesmoke yellow yellowgreen').split(' '),
);

type Declaration = { location: string; property: string; value: string };

async function listFiles(directory: string, extensions: string[]): Promise<string[]> {
	const entries = await readdir(path.join(repo, directory), { withFileTypes: true });
	const files = await Promise.all(
		entries.map(async (entry) => {
			const relative = path.posix.join(directory, entry.name);
			if (entry.isDirectory()) return listFiles(relative, extensions);
			return extensions.some((extension) => entry.name.endsWith(extension)) ? [relative] : [];
		}),
	);
	return files.flat();
}

/** Returns CSS from a .css file, or the contents of <style> blocks in an .astro file. */
async function readStyles(file: string): Promise<string> {
	const source = await readFile(path.join(repo, file), 'utf8');
	if (file.endsWith('.css')) return source;
	// Keep line numbers by blanking everything outside <style> blocks.
	let css = '';
	let cursor = 0;
	for (const match of source.matchAll(/(<style[^>]*>)([\s\S]*?)<\/style>/g)) {
		const start = match.index + match[1].length;
		css += source.slice(cursor, start).replace(/[^\n]/g, ' ') + match[2];
		cursor = start + match[2].length;
	}
	return css + source.slice(cursor).replace(/[^\n]/g, ' ');
}

function stripComments(css: string): string {
	return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
}

function parseDeclarations(file: string, css: string): Declaration[] {
	const source = stripComments(css);
	const declarations: Declaration[] = [];
	for (const block of source.matchAll(/\{([^{}]*)\}/g)) {
		let offset = block.index + 1;
		for (const part of block[1].split(';')) {
			const colon = part.indexOf(':');
			if (colon !== -1) {
				const position = offset + part.length - part.trimStart().length;
				const line = source.slice(0, position).split('\n').length;
				declarations.push({
					location: `${file}:${line}`,
					property: part.slice(0, colon).trim().toLowerCase(),
					value: part.slice(colon + 1).trim(),
				});
			}
			offset += part.length + 1;
		}
	}
	return declarations;
}

function colorProblem(value: string): string | undefined {
	const unquoted = value.replace(/(['"])(?:\\.|(?!\1).)*\1/g, '""');
	const hex = unquoted.match(/#[0-9a-f]{3,8}\b/i);
	if (hex) return `raw color ${hex[0]}`;
	const fn = unquoted.match(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i);
	if (fn) return `raw color ${fn[0]}…)`;
	const word = unquoted
		.toLowerCase()
		.match(/[a-z]+/g)
		?.find((candidate) => namedColors.has(candidate));
	if (word) return `named color ${word}`;
	return undefined;
}

const fontFamilyPattern = /^(?:inherit|var\(--ui-font-(?:sans|display|mono)\))$/;
const fontSizePattern = /^(?:inherit|0|var\(--ui-font-size-[a-z0-9-]+\)|\d*\.?\d+(?:em|%))$/;
const radiusPartPattern = /^(?:0|50%|var\(--ui-radius-(?:xs|sm|md|lg)\)|\d*\.?\d+em)$/;

function ruleProblem({ property, value }: Declaration): string | undefined {
	const color = colorProblem(value);
	if (color) return `${color}; use a --ui-* color token`;
	if (property === 'font-family' && !fontFamilyPattern.test(value)) return 'use var(--ui-font-sans|display|mono)';
	if (property === 'font' && value !== 'inherit') return 'use font-size and font-family with tokens instead of the font shorthand';
	if (property === 'font-size' && !fontSizePattern.test(value)) return 'use a --ui-font-size-* token (or em/% inside a scaled component)';
	if (/^border(?:-[a-z]+)*-radius$/.test(property) && !value.split(/[\s/]+/).every((part) => radiusPartPattern.test(part))) {
		return 'use --ui-radius-* tokens, 0 or 50%';
	}
	return undefined;
}

function customProperties(css: string, selectorPattern: RegExp): Set<string> {
	const names = new Set<string>();
	for (const block of stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
		if (!selectorPattern.test(block[1])) continue;
		for (const match of block[2].matchAll(/(--[a-z0-9-]+)\s*:/g)) names.add(match[1]);
	}
	return names;
}

describe('UI design tokens', async () => {
	const styleFiles = [
		...(await listFiles('src', ['.css'])),
		...(await listFiles('src', ['.astro'])),
	].filter((file) => !excludedFiles.has(file));
	const tokensCss = await readFile(path.join(repo, tokensFile), 'utf8');
	const definedTokens = customProperties(tokensCss, /./);

	test('component styles use tokens instead of raw values', async () => {
		const violations: string[] = [];
		for (const file of styleFiles) {
			for (const declaration of parseDeclarations(file, await readStyles(file))) {
				const problem = ruleProblem(declaration);
				if (problem) violations.push(`${declaration.location} ${declaration.property}: ${declaration.value} — ${problem}`);
			}
		}
		expect(violations).toEqual([]);
	});

	test('every referenced --ui-* token is defined in tokens.css', async () => {
		const sources = await listFiles('src', ['.css', '.astro', '.ts']);
		const missing: string[] = [];
		for (const file of sources) {
			const source = await readFile(path.join(repo, file), 'utf8');
			for (const match of source.matchAll(/var\(\s*(--ui-[a-z0-9-]+)/g)) {
				if (!definedTokens.has(match[1])) missing.push(`${file}: ${match[1]}`);
			}
		}
		expect(missing).toEqual([]);
	});

	test('light and dark themes define the same tokens', () => {
		const light = customProperties(tokensCss, /\[data-editor-theme='light'\]/);
		const dark = customProperties(tokensCss, /\[data-editor-theme='dark'\]/);
		expect(light.size).toBeGreaterThan(0);
		expect([...dark].sort()).toEqual([...light].sort());
	});

	test('tokens are named --ui-*', () => {
		const misnamed = [...definedTokens].filter((name) => !name.startsWith('--ui-'));
		expect(misnamed).toEqual([]);
	});
});
