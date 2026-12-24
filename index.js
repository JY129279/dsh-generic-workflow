/**
 * Generic Workflow — host-only DeepSeek Harness bundle entry.
 * Runtime dependencies: Node.js built-ins only.
 */
import { createGenericWorkflowTool } from './src/tool.js'
import { normalizePluginConfig } from './src/config.js'
import { registerUiRoutes } from './src/ui-server.js'
import { createRunConsole } from './src/ui-runner.js'

export const name = 'generic-workflow'
// sessionProjections is read opportunistically for usage; it is not a hard
// dependency, so the workflow still runs on hosts without token accounting.
export const inject = ['tools', 'workingDirectory']

/**
 * Register the one model-facing tool. Registration belongs to this plugin's
 * Cordis scope; unloading the bundle removes the tool with the context.
 */
export function apply(ctx, config = {}) {
  // Validate the profile/UI config before registering anything. Missing
  // sections keep historical defaults, so an unconfigured row is unchanged.
  const pluginConfig = normalizePluginConfig(config)
  ctx.tools.register(createGenericWorkflowTool(ctx, pluginConfig))
  // Composer run console: starts finished recipes through the durable engine,
  // queues a generated follow-up for the current agent at its paused step,
  // and projects real run progress. It only stores small run ids under
  // DSH_HOME; plugin loading/hot reload never rewrites recipes or products.
  const runs = createRunConsole({ ctx, pluginConfig })
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => runs.dispose(), 'generic-workflow.run-console')
  }
  // The HTTP UI API exists only in compositions with DSH's authenticated
  // connection seam (Web/Desktop); headless/CLI usage keeps working without it.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (uiCtx) => {
      registerUiRoutes(uiCtx, { ctx, config: pluginConfig, runs })
    })
  }
}
