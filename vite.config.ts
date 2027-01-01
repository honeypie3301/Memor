import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, type UserConfig} from 'vite';

export default defineConfig((): UserConfig => {
  const desktopBuild = process.env.MEMOR_DESKTOP_BUILD === '1';
  return {
    base: process.env.VITE_BASE_PATH || './',
    publicDir: desktopBuild ? false : 'public',
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          if (desktopBuild) {
            const publicDir = path.resolve(import.meta.dirname, 'public');
            // The desktop stages its own embedded extension. Public downloads are for the website.
            fs.cpSync(publicDir, distDir, {recursive: true, filter: (entry) => {
              const topLevel = path.relative(publicDir, entry).split(path.sep)[0];
              return topLevel !== 'extension' && topLevel !== 'build_memor_tauri.bat';
            }});
          }
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: [
        {find: /^lucide-react$/, replacement: path.resolve(import.meta.dirname, 'src/lib/icons.ts')},
        {find: '@', replacement: path.resolve(import.meta.dirname, '.')},
      ],
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
