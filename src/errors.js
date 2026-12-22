/** Errors with stable, model- and test-friendly codes. */
export class FlowError extends Error {
  /**
   * @param {string} code stable machine-readable code
   * @param {string} message already-safe explanation (never include secret values)
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details) {
    super(message)
    this.name = 'FlowError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}
