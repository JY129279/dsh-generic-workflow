#!/usr/bin/env node
/** Tiny local report generator used by the command-policy example. No network, no shell. */
import fs from 'node:fs/promises'

const args = process.argv.slice(2)
const value = (flag, fallback) => {
  const index = args.indexOf(flag)
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback
}
const topic = value('--topic', 'daily report')
const output = value('--output')
if (!output) throw new Error('missing --output path')

const facts = [
  `Topic: ${topic}`,
  'Local inputs reviewed: 0 external sources were fetched.',
  'Report shape: one context line, one local-only note, one next action.',
].join('\n')
await fs.writeFile(output, `${facts}\n`, 'utf8')
console.log(facts)
