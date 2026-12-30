const TIMEOUT_MS = 15_000

/** The relay answered, but said no. `code` is its short reason, such as "already_answered". */
export class ApiError extends Error {
  /** @param {number} status @param {any} data */
  constructor(status, data) {
    super(`relay answered ${status}`)
    this.status = status
    this.code = String(data?.error ?? '')
    this.data = data
  }
}

/**
 * @param {string | null} token
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @param {Record<string, string>} [headers]
 * @returns {Promise<any>}
 */
export async function call(token, method, path, body, headers = {}) {
  const res = await fetch(path, {
    method,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      ...headers,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(res.status, data)
  return data
}

/** @param {unknown} err @param {Record<string, string>} [known] Messages for the codes this action can meet. */
export function explain(err, known = {}) {
  if (!(err instanceof ApiError)) return "Can't reach the relay. Check your connection and try again."
  if (err.status === 429) return 'Too many requests. Wait a minute and try again.'
  if (err.status === 401) return 'Your session has ended. Run mesh dashboard to sign in again.'
  return known[err.code] ?? `The relay refused this (${err.code || err.status}).`
}
