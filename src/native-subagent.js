/**
 * Thin adapter from the pure workflow engine to DSH 0.4's native subagent
 * seam. It only ever uses caller-delivered local `spawn` children: no parent
 * completion notice, no inherited transcript, no recursive depth. DSH 0.4
 * removed subagent structured output, so the child receives an explicit JSON
 * instruction and this adapter parses the single JSON value from its final
 * assistant output; the workflow engine still validates it against outputSchema.
 */
import { FlowError } from './errors.js'
import { redactText, sliceUtf8 } from './text.js'

export const NATIVE_SUBAGENT_PROVIDER = 'spawn'

function service(ctx, name) {
  try {
    return typeof ctx?.get === 'function' ? ctx.get(name) : ctx?.[name]
  } catch {
    return undefined
  }
}

function safeMessage(error, limit = 500) {
  return sliceUtf8(redactText(error?.message ?? String(error), []).replace(/[\r\n]+/g, ' ').trim(), limit)
}

function errorCode(error) {
  return typeof error?.code === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{1,80}$/.test(error.code) ? error.code : 'SUBAGENT_FAILED'
}

/** Ask the child to reply with one JSON value only; the shape is the trusted recipe's outputSchema. */
export function structuredOutputInstruction(schema) {
  return `\n\n【工作流结果格式】只返回一个符合下面 JSON Schema 的 JSON 值，不要 Markdown 代码块、解释或额外文字。\n${JSON.stringify(schema)}`
}

/** Parse the single JSON value from the child's final assistant text. */
export function parseStructuredOutput(text) {
  let value = String(text ?? '').replace(/^\uFEFF/, '').trim()
  value = value.replace(/^<think>[\s\S]*?<\/think>\s*/i, '').trim()
  const fence = value.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i)
  if (fence) value = fence[1].trim()
  try { return JSON.parse(value) } catch {}
  for (const [open, close] of [['{', '}'], ['[', ']']]) {
    const start = value.indexOf(open), end = value.lastIndexOf(close)
    if (start >= 0 && end > start) {
      try { return JSON.parse(value.slice(start, end + 1)) } catch {}
    }
  }
  throw new FlowError('SUBAGENT_OUTPUT_INVALID', 'native subagent returned no parseable JSON value; expected one JSON value matching outputSchema')
}

function outputText(result) {
  return (Array.isArray(result?.output) ? result.output : [])
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
}

/**
 * Start one bounded native child and return only its schema-validated
 * structured conclusion plus best-effort usage. Child output/transcript is
 * deliberately never returned.
 */
export async function runNativeSubagent(ctx, parent, request) {
  const subagents = service(ctx, 'subagents')
  if (!subagents || typeof subagents.startActivation !== 'function' || typeof subagents.getProvider !== 'function') {
    throw new FlowError('SUBAGENTS_UNAVAILABLE', `DSH native subagent service is unavailable; the "${NATIVE_SUBAGENT_PROVIDER}" provider cannot start`)
  }
  if (subagents.getProvider(NATIVE_SUBAGENT_PROVIDER) === undefined) {
    throw new FlowError('SUBAGENTS_UNAVAILABLE', `DSH native subagent provider "${NATIVE_SUBAGENT_PROVIDER}" is not registered in this profile`)
  }
  let activation
  try {
    activation = await subagents.startActivation({
      provider: NATIVE_SUBAGENT_PROVIDER,
      label: sliceUtf8(`generic-workflow:${request.workflow}:${request.stepId}`, 80),
      prompt: [{ type: 'text', text: request.outputSchema === undefined ? request.prompt : request.prompt + structuredOutputInstruction(request.outputSchema) }],
      parent,
      signal: request.signal,
      delivery: 'caller',
      // DSH counts this direct child as depth 1 and compares its absolute depth
      // with maxDepth. Allow only that first level; the child cannot delegate
      // to depth 2. Passing 0 here makes the installed native provider reject
      // every workflow child with DEPTH_EXCEEDED before it can run.
      maxDepth: 1,
    })
  } catch (error) {
    throw new FlowError('SUBAGENT_START_FAILED', `native subagent provider "${NATIVE_SUBAGENT_PROVIDER}" could not start (${errorCode(error)}): ${safeMessage(error)}`)
  }
  let result
  try {
    result = await activation.result
  } catch (error) {
    try { await activation.dispose?.() } catch { /* the original failure is more useful */ }
    throw new FlowError('SUBAGENT_FAILED', `native subagent run failed (${errorCode(error)}): ${safeMessage(error)}`)
  }
  if (result?.stopReason !== 'completed') {
    const diagnostic = result?.diagnostic ? `: ${safeMessage(result.diagnostic, 300)}` : ''
    try { await activation.dispose?.() } catch { /* best-effort cleanup */ }
    throw new FlowError('SUBAGENT_FAILED', `native subagent stopped with ${String(result?.stopReason ?? 'unknown')}${diagnostic}`)
  }

  let structured
  try {
    const text = outputText(result)
    if (!text) throw new FlowError('SUBAGENT_OUTPUT_INVALID', 'native subagent returned no assistant text; expected one JSON value matching outputSchema')
    structured = parseStructuredOutput(text)
  } catch (error) {
    try { await activation.dispose?.() } catch { /* the parse failure is more useful */ }
    throw error instanceof FlowError ? error : new FlowError('SUBAGENT_OUTPUT_INVALID', `native subagent returned no parseable JSON value: ${safeMessage(error)}`)
  }

  // Usage attribution is best-effort. A fresh spawn child projects its own
  // provider-reported buckets; if DSH has already released its live session
  // (or the projection is absent), report unavailable rather than guessing.
  let usage = {
    reported: false, status: 'unavailable', source: 'dsh:tokenUsage:child',
    reason: 'native child session was not available for usage attribution',
  }
  try {
    const agents = service(ctx, 'agents')
    const projections = service(ctx, 'sessionProjections')
    const child = agents?.get?.(activation.childId)
    const totals = child?.session && projections?.stateOf
      ? projections.stateOf(child.session, 'tokenUsage')?.totals
      : undefined
    if (totals !== undefined && totals !== null) {
      usage = { reported: true, status: 'measured', source: 'dsh:tokenUsage:child', interval: totals }
    }
  } catch (error) {
    usage = { reported: false, status: 'unavailable', source: 'dsh:tokenUsage:child', reason: `child usage read failed: ${safeMessage(error, 200)}` }
  }
  try { await activation.dispose?.() } catch { /* result already settled; disposal is best-effort cleanup */ }
  return {
    structured,
    usage,
    childSessionId: activation.childId === undefined ? null : String(activation.childId),
    provider: NATIVE_SUBAGENT_PROVIDER,
  }
}
