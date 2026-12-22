#!/usr/bin/env node
/**
 * Domain-neutral example local step. Reads the collected file format emitted
 * by a Generic Workflow `collect` step and writes a deliberately small JSON facts
 * file for the agent step. No network, dependencies, or model calls.
 */
import fs from 'node:fs/promises'

function option(name, fallback) {
  const index = process.argv.indexOf(name)
  if (index === -1) return fallback
  const value = process.argv[index + 1]
  if (value === undefined) throw new Error(`missing value for ${name}`)
  return value
}

const input = option('--input')
const output = option('--output')
const requested = Number.parseInt(option('--max-highlights', '2'), 10)
if (!input || !output) throw new Error('usage: analyze.mjs --input FILE --output FILE [--max-highlights N]')
const maxHighlights = Math.max(1, Math.min(10, Number.isFinite(requested) ? requested : 2))
const collected = await fs.readFile(input, 'utf8')

const notes = []
let current = null
for (const line of collected.split(/\r?\n/)) {
  const header = /^===== FILE: (.+) =====$/.exec(line)
  if (header) {
    if (current) notes.push(current)
    current = { file: header[1], lines: [] }
  } else if (current) {
    current.lines.push(line)
  }
}
if (current) notes.push(current)
if (notes.length === 0) throw new Error('collected input contained no file sections')

const countWords = (text) => text.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*|[\u3400-\u9fff]/g)?.length ?? 0
const keywordCounts = new Map()
let totalWords = 0
let totalCharacters = 0
const facts = []

for (const note of notes) {
  let title = note.file
  let titleSeen = false
  let tags = []
  let score = 0
  const body = []
  for (const line of note.lines) {
    const heading = /^#\s+(.+?)\s*$/.exec(line)
    if (heading && !titleSeen) {
      title = heading[1].trim()
      titleSeen = true
      continue
    }
    const tagLine = /^Tags:\s*(.*?)\s*$/i.exec(line)
    if (tagLine) {
      tags = tagLine[1].split(',').map((tag) => tag.trim().toLowerCase()).filter(Boolean)
      continue
    }
    const scoreLine = /^Score:\s*(-?\d+)\s*$/i.exec(line)
    if (scoreLine) {
      score = Number.parseInt(scoreLine[1], 10)
      continue
    }
    body.push(line)
  }
  const text = body.join(' ').replace(/\s+/g, ' ').trim()
  const words = countWords(note.lines.join(' '))
  totalWords += words
  totalCharacters += note.lines.join('\n').length
  for (const tag of tags) keywordCounts.set(tag, (keywordCounts.get(tag) ?? 0) + 1)
  const excerpt = text.length > 180 ? `${text.slice(0, 177).trimEnd()}...` : text
  facts.push({ title, file: note.file, score, tags, words, excerpt })
}

facts.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'en') || a.file.localeCompare(b.file, 'en'))
const keywords = [...keywordCounts.entries()]
  .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'))
  .slice(0, 6)
  .map(([tag, count]) => ({ tag, count }))

const result = {
  source: { files: notes.length, words: totalWords, characters: totalCharacters },
  keywords,
  highlights: facts.slice(0, maxHighlights),
}
await fs.writeFile(output, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
console.log(`Analyzed ${notes.length} notes, ${totalWords} words, and ${totalCharacters} characters into a bounded facts file.`)
