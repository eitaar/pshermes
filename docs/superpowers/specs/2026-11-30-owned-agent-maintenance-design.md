# Owned Agent maintenance

Implement the dsh 0.2.3-alpha.3 maintenance contract on the shared Pi/Hermes Agent, not a market-specific bypass. An idle Agent accepts one callback synchronously with an abort signal. Public status stays idle; another job, command or deletion must not enter. Queue followups durably and wake only for a requested send, after the callback settles. Stop clears the queue unless keepInbox is requested; disposal must not wake it. whenIdle follows any resumed turn. Ordinary dsh and native runtime protocols are unchanged.
