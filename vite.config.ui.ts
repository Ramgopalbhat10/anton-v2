import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = 'http://127.0.0.1:43128';

export default defineConfig({
	root: 'src/web',
	// The API and UI run separate Vite servers; their optimized modules must not overwrite each other.
	cacheDir: new URL('./node_modules/.vite/ui', import.meta.url).pathname,
	plugins: [react(), tailwindcss()],
	worker: { format: 'es' },
	resolve: {
		alias: [
			{ find: '@', replacement: new URL('./src/web', import.meta.url).pathname },
			{ find: /^shiki(?:$|\/.*)/, replacement: new URL('./src/web/lib/empty-shiki.ts', import.meta.url).pathname },
		],
	},
	server: {
		host: '127.0.0.1',
		port: 43127,
		strictPort: true,
		proxy: {
			'/api': { target: api, changeOrigin: true },
			// Host stays as the browser sent it, so the terminal's same-origin check passes.
			'/vm': { target: api, ws: true },
		},
	},
	build: {
		outDir: '../../dist/client',
		emptyOutDir: true,
		rolldownOptions: {
			output: {
				codeSplitting: {
					groups: [
						{
							name: 'vendor-react',
							test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
							priority: 40,
						},
						{
							name: 'vendor-tanstack',
							tags: ['$initial'],
							test: /[\\/]node_modules[\\/]@tanstack[\\/]/,
							priority: 30,
						},
						{
							name: 'vendor-radix',
							tags: ['$initial'],
							test: /[\\/]node_modules[\\/](?:radix-ui|@radix-ui)[\\/]/,
							priority: 20,
						},
						{
							name: 'vendor-libs',
							tags: ['$initial'],
							test: /[\\/]node_modules[\\/]/,
							priority: 10,
						},
						{
							name: 'app-shared',
							tags: ['$initial'],
							priority: 5,
						},
					],
				},
			},
		},
	},
});
