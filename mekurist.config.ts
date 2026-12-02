import type { RendererConfig } from './packages/renderer/index.js';
import { calloutPlugin } from './plugins/callout.js';

/** Root project extensions are loaded by both development preview and static presentation. */
export const rendererConfig: RendererConfig = {
	plugins: [calloutPlugin],
};

