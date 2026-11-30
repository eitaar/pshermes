# Add API-key connections from Overview

Owner-only, add-only: accept an ID, base URL and key. Persist a private per-connection sidecar without changing provider.yml, make it visible to the running catalog, and return only the count of confirmed chat models (or a listing failure). Never test inference, guess endpoints or change session selections.

1. Test authenticated add, collision, live listing and reload with dummy credentials. Implement private no-replace publication and the local admin route.
2. Forward only through the existing dsh owner management boundary. Render the form on Overview for configured local providers, distinguish saving from discovery and clear the key.
3. Run provider and dashboard regressions. No live account, daily profile or preview mutation.
