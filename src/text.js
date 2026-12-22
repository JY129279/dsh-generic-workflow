/** UTF-8 byte accounting, bounded previews, and best-effort secret redaction. */

export const REDACTED = '[REDACTED]'

export function utf8Bytes(value) {
  return Buffer.byteLength(value, 'utf8')
}

/** Count text lines; a final newline terminates the last line, not an empty one. */
export function countLines(value) {
  if (value.length === 0) return 0
  const breaks = value.match(/\r\n|\r|\n/g)?.length ?? 0
  return breaks + (/[\r\n]$/.test(value) ? 0 : 1)
}

/** Keep at most maxBytes of UTF-8 without splitting a code point. */
export function sliceUtf8(value, maxBytes) {
  if (maxBytes <= 0) return ''
  const buffer = Buffer.from(value, 'utf8')
  if (buffer.length <= maxBytes) return value
  let end = maxBytes
  // The byte at `end` is the first excluded byte. If it is a continuation
  // byte, the cut landed inside a character: walk back to that character's
  // leading byte and drop the incomplete character.
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end--
  return buffer.subarray(0, end).toString('utf8')
}

/** Keep the tail within maxBytes without splitting a code point. */
export function tailUtf8(value, maxBytes) {
  if (maxBytes <= 0) return ''
  const buffer = Buffer.from(value, 'utf8')
  if (buffer.length <= maxBytes) return value
  let start = buffer.length - maxBytes
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start++
  return buffer.subarray(start).toString('utf8')
}

/**
 * Truncate to a byte cap and always leave an explicit marker when data was
 * omitted. The marker reports the original size and, when known, where the
 * complete text remains available. The returned text never exceeds maxBytes.
 */
export function truncateUtf8(value, maxBytes, options = {}) {
  const total = utf8Bytes(value)
  if (maxBytes <= 0) {
    return { text: '', truncated: total > 0, keptBytes: 0, totalBytes: total }
  }
  if (total <= maxBytes) {
    return { text: value, truncated: false, keptBytes: total, totalBytes: total }
  }
  const compact = '\n...[truncated]'
  if (maxBytes <= utf8Bytes(compact)) {
    const kept = sliceUtf8(value, maxBytes)
    return { text: kept, truncated: true, keptBytes: utf8Bytes(kept), totalBytes: total }
  }
  const fullAt = options.fullAt ? String(options.fullAt).replace(/[\r\n]/g, ' ') : undefined
  const makeMarker = (kept) => fullAt
    ? `\n...[truncated: kept ${kept} of ${total} bytes; full text: ${fullAt}]`
    : `\n...[truncated: kept ${kept} of ${total} bytes]`
  if (maxBytes < utf8Bytes(makeMarker(total))) {
    const kept = sliceUtf8(value, maxBytes - utf8Bytes(compact))
    const text = kept + compact
    return { text, truncated: true, keptBytes: utf8Bytes(kept), totalBytes: total }
  }

  let budget = Math.max(0, maxBytes - utf8Bytes(makeMarker(total)))
  for (let attempt = 0; attempt < 8; attempt++) {
    const kept = sliceUtf8(value, budget)
    const marker = makeMarker(utf8Bytes(kept))
    const next = Math.max(0, maxBytes - utf8Bytes(marker))
    if (next === budget) {
      const text = kept + marker
      return { text, truncated: true, keptBytes: utf8Bytes(kept), totalBytes: total }
    }
    budget = next
  }
  // Extremely small caps (the tool rejects caps below 256 bytes) may not fit
  // a descriptive marker. Fall back to an explicit, compact marker.
  const kept = sliceUtf8(value, Math.max(0, maxBytes - utf8Bytes(compact)))
  const text = kept + compact
  return { text, truncated: true, keptBytes: utf8Bytes(kept), totalBytes: total }
}

/**
 * Redact declared secret input values plus common credential shapes before
 * text is written to a log or shown to the model. This is defense in depth,
 * not a guarantee that arbitrary command output contains no sensitive data.
 */
export function redactText(value, secrets = []) {
  let text = String(value)
  const values = [...new Set(secrets.map(String).filter((item) => item.length > 0))]
    .sort((a, b) => b.length - a.length)
  for (const secret of values) {
    text = text.split(secret).join(REDACTED)
  }
  text = text.replace(
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    '[REDACTED PRIVATE KEY]',
  )
  text = text.replace(/\b(?:sk|pk)-[A-Za-z0-9_-]{12,}\b/g, REDACTED)
  text = text.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g, REDACTED)
  text = text.replace(/\bAKIA[0-9A-Z]{16}\b/g, REDACTED)
  text = text.replace(/\b(Bearer)(\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, `$1$2${REDACTED}`)
  text = text.replace(
    /\b(api[_-]?key|apikey|access[_-]?token|token|secret|password|passwd|authorization)\b(\s*[:=]\s*)(["']?)([^\s"'`,;]+)\3/gi,
    `$1$2$3${REDACTED}$3`,
  )
  text = text.replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s/@]+(@)/gi, `$1${REDACTED}$2`)
  return text
}
