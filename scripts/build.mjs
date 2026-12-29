#!/usr/bin/env node
/**
 * Zero-dependency bundler for From Spark to Safety 2.0.
 *
 * Compiles two independent, self-contained, offline-ready HTML applications into dist/:
 *   1. KidzMash Simulator -> dist/index.html & dist/fire-flow-simulator.html
 *   2. Fire Department Training Simulator -> dist/fire-training.html
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const distDir = resolve(rootDir, 'dist');

const APPS = [
  {
    name: 'KidzMash Simulator',
    template: 'src/index.html',
    css: 'src/styles/main.css',
    jsOrder: [
      'src/js/config.js',
      'src/js/physics.js',
      'src/js/audio.js',
      'src/js/renderer.js',
      'src/js/app.js',
    ],
    outputs: ['index.html', 'fire-flow-simulator.html'],
  },
  {
    name: 'Fire Department Training Simulator',
    template: 'src/training/index.html',
    css: 'src/training/styles/training.css',
    jsOrder: [
      'src/training/js/config.js',
      'src/training/js/physics.js',
      'src/training/js/audio.js',
      'src/training/js/renderer.js',
      'src/training/js/app.js',
    ],
    outputs: ['fire-training.html'],
  },
];

/**
 * Strips ESM import/export syntax so modular source files run cleanly inside
 * an inline classic <script> IIFE (allowing file:// offline execution without
 * CORS module restrictions).
 */
function stripModuleSyntax(source, fileLabel) {
  const cleaned = source
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*export\s+(?=(const|let|var|function|class)\b)/gm, '')
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, '');

  return `// ===== ${fileLabel} =====\n${cleaned.trim()}\n`;
}

function buildApp(app) {
  const template = readFileSync(resolve(rootDir, app.template), 'utf8');
  const css = readFileSync(resolve(rootDir, app.css), 'utf8');

  const bundledJsParts = app.jsOrder.map((relPath) => {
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
  for (const outName of app.outputs) {
    writeFileSync(resolve(distDir, outName), html, 'utf8');
  }

  const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
  console.log(`Built ${app.outputs.map((o) => `dist/${o}`).join(' & ')} (${kb} KB, zero external dependencies).`);
}

for (const app of APPS) {
  buildApp(app);
}
