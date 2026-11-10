const transportCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_ALTNAME_INVALID'])
export const siwcTransportCode = value => transportCodes.has(value) ? value : undefined

const quotaCodes = new Set(['subscription_sharing_usage_limit_exceeded', 'subscription_sharing_workplace_individual_usage_limit_exceeded'])
export const siwcQuotaCode = value => quotaCodes.has(value) ? value : undefined

/** Observe complete raw frames before the SDK consumes errors; forward native bytes unchanged. */
export function observeSiwcQuotaErrors(response, onQuotaCode) {
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  if (!response.ok || !response.body || (mediaType && mediaType !== 'text/event-stream')) return response
  const decoder = new TextDecoder()
  let line = ''
  let data = ''
  let oversized = false
  let afterCR = false
  const endLine = () => {
    if (!line) {
      if (!oversized && data) {
        try {
          const event = JSON.parse(data)
          const code = event?.type === 'error' ? siwcQuotaCode(event.code) : undefined
          if (code) onQuotaCode(code)
        } catch { /* Invalid or non-JSON frames stay the native parser's responsibility. */ }
      }
      data = ''; oversized = false
    } else if (!oversized && line.startsWith('data:')) {
      data += (data ? '\n' : '') + line.slice(5).replace(/^ /, '')
      if (data.length > 65536) oversized = true
    }
    line = ''
  }
  const observe = text => {
    for (const character of text) {
      if (afterCR) { afterCR = false; if (character === '\n') continue }
      if (character === '\r' || character === '\n') { endLine(); afterCR = character === '\r' }
      // shortcut: skip diagnostic frames over 64 KiB; expand only if qualified provider errors require it.
      else if (line.length < 65536) line += character
      else oversized = true
    }
  }
  return new Response(response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) { observe(decoder.decode(chunk, { stream: true })); controller.enqueue(chunk) },
    flush() { observe(decoder.decode()) },
  })), { status: response.status, statusText: response.statusText, headers: response.headers })
}
