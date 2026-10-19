---
status: accepted
---

# Default predictive prewarming to off

When the user has not explicitly enabled prewarming, pshermes runs sessions and delegated tasks normally and starts their selected runners only when needed. Enabling prewarming opts into speculative classifier calls and extra idle processes. Default-off avoids unexpected predictor usage and resource consumption, while users who value faster delegation can turn it on explicitly. A missing predictor is never an application failure (ADR-0040).

The exact configuration key, scope of the setting, and whether changing it requires a restart are later implementation details.
