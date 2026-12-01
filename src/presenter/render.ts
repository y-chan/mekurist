import type { RenderProject, RenderSlide } from '../../packages/renderer/index.js';
import { renderSlide } from '../../packages/renderer/index.js';
import { rendererConfig } from '../../mekurist.config.js';

/** Use the project-local component registry in the editor, dev middleware, and static presenter. */
export function renderProjectSlide(project: RenderProject, slide: RenderSlide, base = '/') {
	return renderSlide(project, slide, base, rendererConfig);
}
