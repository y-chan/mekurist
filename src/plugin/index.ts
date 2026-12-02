import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePath, runnerImport, type Plugin, type ResolvedConfig } from 'vite';
import { devApi } from '../../packages/core/dev-api.js';
import { readProject } from '../../packages/core/project.js';
import { renderSlide, type RendererConfig } from '../../packages/renderer/index.js';
import { escapeHtml, renderPresenterPage } from '../presenter/page.js';

export interface MekuristOptions {
	/** Project directory that holds the presentation. Defaults to the Vite root. */
	root?: string;
}

/** The directory that contains Mekurist's own `src/`, whether this file runs from source or from a build. */
function findAppRoot() {
	let directory = path.dirname(fileURLToPath(import.meta.url));
	while (!existsSync(path.join(directory, 'src', 'editor', 'index.html'))) {
		const parent = path.dirname(directory);
		if (parent === directory) throw new Error('Mekurist could not find its editor files.');
		directory = parent;
	}
	return directory;
}

const appRoot = findAppRoot();
const editorHtml = path.join(appRoot, 'src', 'editor', 'index.html');
const editorEntry = path.join(appRoot, 'src', 'editor', 'editor.ts');
const presenterEntry = path.join(appRoot, 'src', 'presenter', 'presenter.ts');
const configFiles = ['mekurist.config.ts', 'mekurist.config.mts', 'mekurist.config.js', 'mekurist.config.mjs'];

/** Loads the project's renderer plugins from `mekurist.config.*`, if there is one. */
async function loadRendererConfig(root: string): Promise<RendererConfig> {
	const file = configFiles.map((name) => path.join(root, name)).find((candidate) => existsSync(candidate));
	if (!file) return {};
	const { module } = await runnerImport<{ default?: RendererConfig; rendererConfig?: RendererConfig }>(file, {
		root,
		configFile: false,
		logLevel: 'error',
	});
	return module.default ?? module.rendererConfig ?? {};
}

function editableComponents(config: RendererConfig) {
	return (config.plugins ?? []).flatMap((plugin) =>
		plugin.components.filter((component) => component.editableText).map((component) => component.name),
	);
}

function sendHtml(response: ServerResponse, html: string) {
	response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
	response.end(html);
}

/** A small page that sends visitors of the site root to the presentation. */
const redirectHtml = `<!doctype html>
<html lang="en">
	<head>
		<meta charset="utf-8" />
		<meta http-equiv="refresh" content="0;url=present/" />
		<meta name="robots" content="noindex" />
		<title>Redirecting to the presentation</title>
	</head>
	<body><a href="present/">Open the presentation</a></body>
</html>
`;

/**
 * Vite plugin that turns a project directory into a Mekurist editor (`vite`) and a static
 * presentation (`vite build`). The editor and its write API exist only on the development server.
 */
export default function mekurist(options: MekuristOptions = {}): Plugin {
	let resolved: ResolvedConfig;
	let projectRoot: string;
	let presentHtmlId: string;

	return {
		name: 'mekurist',
		enforce: 'pre',
		config(userConfig, env) {
			const isDevServer = env.command === 'serve' && !env.isPreview;
			const root = path.resolve(userConfig.root ?? process.cwd());
			presentHtmlId = normalizePath(path.join(root, 'present', 'index.html'));
			return {
				base: userConfig.base ?? process.env.MEKURIST_BASE,
				// Mekurist serves its own pages; there is no index.html in the project.
				appType: isDevServer ? 'custom' : userConfig.appType,
				server: { host: userConfig.server?.host ?? '127.0.0.1' },
				optimizeDeps: { entries: [editorEntry, presenterEntry] },
				build: {
					assetsDir: userConfig.build?.assetsDir ?? '_mekurist',
					// The presentation is the only page of the static site.
					rolldownOptions: env.command === 'build' ? { input: { present: presentHtmlId } } : undefined,
				},
			};
		},
		configResolved(config) {
			resolved = config;
			projectRoot = path.resolve(options.root ?? config.root);
		},
		async configureServer(server) {
			const rendererConfig = await loadRendererConfig(projectRoot);
			const base = server.config.base;
			devApi({
				root: projectRoot,
				base,
				renderSlide: (project, slide, slideBase) => renderSlide(project, slide, slideBase, rendererConfig),
				editablePluginComponents: editableComponents(rendererConfig),
			}).configureServer(server);

			server.middlewares.use((request, response, next) => {
				if (request.method !== 'GET' && request.method !== 'HEAD') return next();
				const pathname = (request.url ?? '/').split(/[?#]/, 1)[0];
				if (pathname === base.slice(0, -1) && base !== '/') {
					response.writeHead(302, { Location: base }).end();
					return;
				}
				if (!pathname.startsWith(base)) return next();
				const route = pathname.slice(base.length);
				if (route === 'present') {
					response.writeHead(302, { Location: `${base}present/` }).end();
					return;
				}
				const page = route === '' || route === 'index.html' ? 'editor' : route === 'present/' || route === 'present/index.html' ? 'present' : undefined;
				if (!page) return next();
				void (async () => {
					let html: string;
					if (page === 'editor') {
						html = (await readFile(editorHtml, 'utf8'))
							.replaceAll('%MEKURIST_BASE%', escapeHtml(base))
							.replaceAll('%MEKURIST_EDITOR_ENTRY%', `/@fs/${normalizePath(editorEntry).replace(/^\//, '')}`);
					} else {
						html = await renderPresenterPage(await readProject(projectRoot), {
							base,
							config: rendererConfig,
							scriptSrc: `/@fs/${normalizePath(presenterEntry).replace(/^\//, '')}`,
						});
					}
					sendHtml(response, await server.transformIndexHtml(`/${route}`, html, request.originalUrl));
				})().catch(next);
			});
		},
		resolveId(id) {
			if (id === presentHtmlId) return id;
		},
		async load(id) {
			if (id !== presentHtmlId) return;
			const rendererConfig = await loadRendererConfig(projectRoot);
			return renderPresenterPage(await readProject(projectRoot), {
				base: resolved.base,
				config: rendererConfig,
				scriptSrc: normalizePath(presenterEntry),
			});
		},
		generateBundle() {
			this.emitFile({ type: 'asset', fileName: 'index.html', source: redirectHtml });
		},
	};
}
