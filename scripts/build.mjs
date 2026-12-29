#!/usr/bin/env node
/**
 * Zero-dependency bundler for From Spark to Safety 2.0.
 *
 * Combines src/index.html, src/styles/main.css, and src/js/*.js into a single
 * self-contained, offline-ready HTML document written to both:
 *   - dist/index.html (GitHub Pages entry point)
 *   - dist/fire-flow-simulator.html (standalone KidzMash handout/presenter file)
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const srcDir = resolve(rootDir, 'src');
const distDir = resolve(rootDir, 'dist');

const JS_ORDER = [
  'src/js/config.js',
  'src/js/physics.js',
  'src/js/audio.js',
  'src/js/renderer.js',
  'src/js/app.js',
];

/**
 * Strips ESM import/export syntax so modular source files run cleanly inside
 * an inline classic <script> IIFE (allowing file:// offline execution without
 * CORS module restrictions).
 */
function stripModuleSyntax(source, fileLabel) {
  const cleaned = source
    // Remove static import lines (single or multi-line)
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    // Convert `export const/let/var/function/class` to plain declarations
    .replace(/^\s*export\s+(?=(const|let|var|function|class)\b)/gm, '')
    // Remove bare `export { ... };` blocks
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, '');

  return `// ===== ${fileLabel} =====\n${cleaned.trim()}\n`;
}

function build() {
  const template = readFileSync(resolve(srcDir, 'index.html'), 'utf8');
  const css = readFileSync(resolve(srcDir, 'styles/main.css'), 'utf8');

  const bundledJsParts = JS_ORDER.map((relPath) => {
    const raw = readFileSync(resolve(rootDir, relPath), 'utf8');
    return stripModuleSyntax(raw, relPath);
  });

  const inlineJs = [
    '(function () {',
    "  'use strict';",
    '',
    ...bundledJsParts,
    '})();',
  ].join('\n');

  const html = template
    .replace('/* INLINE_CSS */', () => css)
    .replace('/* INLINE_JS */', () => inlineJs);

  mkdirSync(distDir, { recursive: true });
  const indexPath = resolve(distDir, 'index.html');
  const namedPath = resolve(distDir, 'fire-flow-simulator.html');

  writeFileSync(indexPath, html, 'utf8');
  writeFileSync(namedPath, html, 'utf8');

  const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
  console.log(`Built dist/index.html & dist/fire-flow-simulator.html (${kb} KB, zero external dependencies).`);
}

build();
