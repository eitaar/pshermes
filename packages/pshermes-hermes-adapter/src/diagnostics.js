/**
 * Failure classification for a turn that did not succeed.
 *
 * Categories are preserved, never invented: a harness-reported code is kept verbatim, a few
 * provider-independent shapes are recognised, and everything else is `unknown` rather than a
 * guessed category that would mislead an owner diagnosing a failure.
 */

/** Codes that are worth their own category because the owner acts differently on each. */
const PATTERNS = [
  [/quota|insufficient[_ ]quota|billing|credit/i, 'quota'],
  [/rate[_ ]?limit|too many requests|\b429\b/i, 'rate-limit'],
  [/context[_ ]length|too many tokens|context window/i, 'context-overflow'],
  [/overload|\b503\b|unavailable/i, 'provider-unavailable'],
  [/timed? ?out|ETIMEDOUT|deadline/i, 'timeout'],
]

/**
 * Classify one failure into a durable diagnostic record.
 *
 * @param error - the rejection, an Error or any thrown value.
 * @returns `{code, message}` where `code` is the harness code when one exists.
 */
export function classifyFailure(error) {
  const message = typeof error?.message === 'string' && error.message ? error.message
    : typeof error === 'string' && error ? error
      : 'The turn failed without a message'
  const reported = typeof error?.code === 'string' ? error.code : undefined
  // A category the runtime already decided (auth/*, pshermes/*) is authoritative; re-deriving it
  // from the message text would let wording override an explicit decision.
  if (reported !== undefined) return { code: reported, message }
  const matched = PATTERNS.find(([pattern]) => pattern.test(message))
  return { code: matched ? matched[1] : 'unknown', message }
}
