/**
 * Generic Workflow — host-only DeepSeek Harness bundle entry.
 * Runtime dependencies: Node.js built-ins only.
 */
import { createGenericWorkflowTool } from './src/tool.js'

export const name = 'generic-workflow'
// sessionProjections is read opportunistically for usage; it is not a hard
// dependency, so the workflow still runs on hosts without token accounting.
export const inject = ['tools', 'workingDirectory']

/**
 * Register the one model-facing tool. Registration belongs to this plugin's
 * Cordis scope; unloading the bundle removes the tool with the context.
 */
export function apply(ctx) {
  ctx.tools.register(createGenericWorkflowTool(ctx))
}
