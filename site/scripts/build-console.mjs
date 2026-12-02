import { readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const frontend = await realpath(resolve(process.env.PREVIEW_FRONTEND || join(site, '../frontend')));
const require = createRequire(join(frontend, 'package.json'));
const { build, normalizePath } = require('vite');
const source = normalizePath(join(frontend, 'src'));
const preview = normalizePath(join(site, 'preview'));

// Use the selected release's JSX transform and dependencies for all of its real components.
await build({
  root: frontend,
  configFile: join(frontend, 'vite.config.ts'),
  base: './',
  publicDir: false,
  resolve: { dedupe: ['solid-js'] },
  plugins: [
    {
      name: 'cloud-release-preview',
      enforce: 'pre',
      resolveId(id, importer) {
        if (id === 'cloud-console-entry') return source + '/index.tsx';
        if (id === 'cloud-console-theme') return source + '/components/ThemeContext.tsx';
        if (importer === source + '/index.tsx' && id === './components/ThemeContext')
          return preview + '/theme.tsx';
        if (importer === source + '/App.tsx' && id === './components/LoginForm')
          return preview + '/login.ts';
        if (importer?.startsWith(source + '/') && id.endsWith('/WebRTCService'))
          return preview + '/remote.ts';
      },
      async load(id) {
        if (id === source + '/App.tsx' || id === source + '/components/BindPage.tsx') {
          const contents = await readFile(id, 'utf8');
          return contents.replaceAll(
            'src="/favicon-48.png"',
            'src={document.documentElement.dataset.logo}',
          );
        }
      },
      async generateBundle() {
        const logo = await readFile(join(frontend, '../assets/XXTCloudControl.svg'));
        this.emitFile({ type: 'asset', fileName: 'logo.svg', source: logo });
        // A moved release import must surface here before Pages publishes an unusable login or remote.
        for (const adapter of ['login.ts', 'remote.ts']) {
          if (!this.getModuleInfo(preview + '/' + adapter)?.isIncluded)
            this.error('Console did not include preview/' + adapter);
        }
      },
    },
  ],
  build: {
    outDir: join(site, 'public/console-ui'),
    emptyOutDir: true,
    rollupOptions: { input: preview + '/entry.ts', output: { entryFileNames: 'console.js' } },
  },
});
