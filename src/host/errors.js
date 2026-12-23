/** An error that can be returned to the Settings page as-is. */
export class HubError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'HubError'
    this.code = code
    this.status = status
  }
}
