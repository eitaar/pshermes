// pshermes local provider — ADR-0146.
// One process, started manually. Serves:
//   GET  /v1/models            — merged upstream catalogs (chat-capable only are marked selectable)
//   POST /v1/responses        — verbatim relay to the model's upstream (SIWC or API key)
//   POST /v1/chat/completions — verbatim relay (same rule)
// Credentials live only here; harnesses hold a local inference key and never see upstream secrets.

import { createServer } from './server.js'

export { createServer }
export default { createServer }
