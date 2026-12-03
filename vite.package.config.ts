import path from 'node:path';
import { defineConfig } from 'vite';

/**
 * Builds the Node entry points of the published `mekurist` package into lib/.
 * Node does not strip TypeScript types inside node_modules, so `mekurist/vite` and
 * `mekurist/sdk` ship as JavaScript. The browser code in src/ and packages/ ships as
 * source and is compiled by the project's Vite server.
 */
export default defineConfig({
	publicDir: false,
	build: {
		ssr: true,
		target: 'node22',
		outDir: 'lib',
		emptyOutDir: true,
		minify: false,
		rolldownOptions: {
			input: { vite: 'src/plugin/index.ts', sdk: 'packages/sdk/index.ts' },
			// Dependencies stay imports so that the project's own React and Vite are used.
			external: (id) => !id.startsWith('.') && !path.isAbsolute(id) && !id.startsWith('\0'),
			output: { entryFileNames: '[name].js', chunkFileNames: 'chunks/[name]-[hash].js' },
		},
	},
});
