import { defineConfig } from './packages/sdk/index.js';
import { calloutPlugin } from './plugins/callout.js';

/** Project extensions are loaded by both the editor and the static presentation. Restart the editor after changing them. */
export default defineConfig({
	plugins: [calloutPlugin],
});
