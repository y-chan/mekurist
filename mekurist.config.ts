import type { RendererConfig } from './packages/renderer/index.js';
import { calloutPlugin } from './plugins/callout.js';

/** Root project extensions are loaded by both development preview and static presentation. */
export const rendererConfig: RendererConfig = {
	plugins: [calloutPlugin],
};

export const editablePluginComponents = (rendererConfig.plugins ?? []).flatMap((plugin) =>
	plugin.components.filter((component) => component.editableText).map((component) => component.name),
);
