/**
 * Thin adapter from the pure workflow engine to DSH 0.3's native subagent
 * seam. It only ever uses caller-delivered, structured local `spawn` children:
 * no parent completion notice, no inherited transcript, no recursive depth.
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
      prompt: [{ type: 'text', text: request.prompt }],
      parent,
      signal: request.signal,
      delivery: 'caller',
      outputSchema: request.outputSchema,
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
    structured: result.structured,
    usage,
    childSessionId: activation.childId === undefined ? null : String(activation.childId),
    provider: NATIVE_SUBAGENT_PROVIDER,
  }
}
