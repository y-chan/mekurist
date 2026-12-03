import { defineConfig } from 'vite';
import mekurist from './src/plugin/index.ts';

export default defineConfig({
	plugins: [mekurist()],
});
