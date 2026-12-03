import type { Project } from '../../packages/core/project.js';
import { renderSlide, type RendererConfig } from '../../packages/renderer/index.js';

export function escapeHtml(value: string) {
	return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

/**
 * Renders the presenter document: every presented slide as static HTML plus the controls.
 * The development server and the static build both serve this page.
 */
export async function renderPresenterPage(project: Project, options: { base: string; config: RendererConfig; scriptSrc: string }) {
	// Skipped slides stay in the project but are left out of the presentation entirely,
	// so their content never reaches the published HTML. The whole project is still passed
	// to the renderer so `{section}` inheritance sees skipped slides.
	const presentedSlides = project.slides.filter((slide) => !slide.skip);
	const renderedSlides = await Promise.all(
		presentedSlides.map((slide) => renderSlide(project, slide, options.base, options.config)),
	);
	const title = escapeHtml(project.title);
	const sections = presentedSlides.map((slide, index) => `<section class="${index === 0 ? 'presenter-slide is-active' : 'presenter-slide'}" data-slide-id="${escapeHtml(slide.id)}" data-slide-title="${escapeHtml(slide.title)}" data-transition="${escapeHtml(slide.transition ?? 'none')}" aria-label="${escapeHtml(`Slide ${index + 1}: ${slide.title}`)}" aria-hidden="${index === 0 ? 'false' : 'true'}">${renderedSlides[index]}</section>`);

	return `<!doctype html>
<html lang="en" data-editor-theme="dark">
	<head>
		<meta charset="utf-8" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
		<!-- Keep in sync with --ui-canvas (dark) in src/styles/tokens.css. -->
		<meta name="theme-color" content="#191b19" />
		<title>${title} · Mekurist</title>
	</head>
	<body>
		<main class="presenter" data-width="${project.width}" data-height="${project.height}" tabindex="-1" aria-label="${title} presentation">
			<div class="presenter-viewport" aria-live="off">
				${sections.join('\n\t\t\t\t')}
			</div>
			<nav class="presenter-controls" aria-label="Presentation controls">
				<div class="presenter-brand">mekurist.</div>
				<div class="presenter-actions">
					<button type="button" data-action="previous" aria-label="Previous slide" title="Previous slide (←)" disabled>
						<span aria-hidden="true">←</span>
					</button>
					<output data-slide-counter aria-live="polite">${presentedSlides.length ? 1 : 0} / ${presentedSlides.length}</output>
					<button type="button" data-action="next" aria-label="Next slide" title="Next slide (→)">
						<span aria-hidden="true">→</span>
					</button>
					<button type="button" data-action="fullscreen" aria-label="Toggle full screen" title="Toggle full screen (F)">
						<span aria-hidden="true">⛶</span>
					</button>
				</div>
			</nav>
		</main>
		<script type="module" src="${escapeHtml(options.scriptSrc)}"></script>
	</body>
</html>
`;
}
