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

/**
 * This turn's own token counts, as the difference against a session-cumulative baseline.
 *
 * Hermes reports `session_input_tokens` and friends, which grow for the whole session. dsh sums
 * whatever it is given, so forwarding a cumulative value would stack the entire session again on
 * every turn. A difference can be wrong when compaction or a concurrent task moved the total, so
 * a shrinking or unmeasurable count yields `undefined` rather than a fabricated figure.
 *
 * @param cumulative - `{input, output}` as reported at the end of the turn.
 * @param baseline - the same shape recorded when the turn started, or `undefined` on a first turn.
 * @returns `{input, output}` for this turn, or `undefined` when it cannot be measured.
 */
export function turnUsageDelta(cumulative, baseline) {
  if (cumulative === null || typeof cumulative !== 'object') return undefined
  const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
  const input = number(cumulative.input)
  const output = number(cumulative.output)
  if (input === undefined || output === undefined) return undefined
  // A session that started before this runtime existed already has counts; without a baseline
  // recorded at turn start, the cumulative total is not this turn's.
  const baseInput = baseline === undefined ? 0 : number(baseline.input)
  const baseOutput = baseline === undefined ? 0 : number(baseline.output)
  if (baseInput === undefined || baseOutput === undefined) return undefined
  if (input < baseInput || output < baseOutput) return undefined
  const deltaInput = input - baseInput
  const deltaOutput = output - baseOutput
  // Hermes reports a cache-hit rate rather than a cached-token count. Both harnesses divide the
  // cached count by the same denominator — uncached input plus cached input plus cache writes —
  // so the count is recoverable: c = u * r / (1 - r). The rate is cumulative for the session, so
  // like every other figure here it is differenced against the baseline.
  const pct = cumulative.cache_hit_pct
  const rate = typeof pct === 'number' && Number.isFinite(pct) && pct > 0 && pct < 100 ? pct / 100 : undefined
  const cumulativeCached = rate === undefined ? undefined : Math.round(input * rate / (1 - rate))
  const baseCached = baseline?.cacheRead === undefined ? 0 : baseline.cacheRead
  const cacheRead = cumulativeCached === undefined ? undefined : cumulativeCached - baseCached
  return {
    input: deltaInput,
    output: deltaOutput,
    ...(cacheRead === undefined || cacheRead < 0 ? {} : { cacheRead }),
    // Kept so the next turn can difference against the cumulative cached count it implies.
    ...(cumulativeCached === undefined ? {} : { cumulativeCacheRead: cumulativeCached }),
  }
}
