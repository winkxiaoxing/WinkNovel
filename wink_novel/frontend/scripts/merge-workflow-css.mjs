#!/usr/bin/env node
/**
 * Rebuild workflow.css from styles/*.css modules (Sprint 3).
 * Run: node scripts/merge-workflow-css.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const stylesDir = join(root, 'src/features/workflow/styles')
const outFile = join(root, 'src/features/workflow/workflow.css')

const order = [
  'legacy-editor.css',
  'studio-tokens.css',
  'studio-shell.css',
  'canvas-toolbar.css',
  'workbench-layout.css',
  'inspector-base.css',
  'subviews.css',
  'responsive.css',
  'product-ext.css',
  'dock.css',
  'run-history.css',
  'studio-brand.css',
  'workbench-v2.css',
  'visual-v3.css',
  'inspector-typography.css',
  'market-cards.css',
  'strategy-bar.css',
  'node-library.css',
  'motion.css',
  'overrides.css',
  'interactions.css',
  'pet.css',
  'writing-run.css',
]

const header = `/* AUTO-GENERATED — edit files in styles/ then run: node scripts/merge-workflow-css.mjs */\n`
const parts = [header]

for (const name of order) {
  const text = readFileSync(join(stylesDir, name), 'utf8')
  parts.push(`/* === ${name} === */\n${text}`)
}

const merged = parts.join('\n')
const balance = merged.split('{').length - merged.split('}').length
if (balance !== 0) {
  console.error(`Brace imbalance: ${balance}`)
  process.exit(1)
}

writeFileSync(outFile, merged, 'utf8')
console.log(`Wrote ${outFile} (${merged.split('\n').length} lines)`)
