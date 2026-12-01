// @ts-check
import { defineConfig } from 'astro/config';
import { devApi } from './packages/core/dev-api.ts';
import { renderProjectSlide } from './src/presenter/render.ts';
import { editablePluginComponents } from './mekurist.config.ts';

const base = process.env.MEKURIST_BASE ?? '/';

export default defineConfig({
  base,
  server: { host: '127.0.0.1' },
  devToolbar: { enabled: false },
  // Astro strips the URL base before user Vite middleware runs.
  vite: { plugins: [devApi({ base, routeBase: '/', renderSlide: renderProjectSlide, editablePluginComponents })] },
});
