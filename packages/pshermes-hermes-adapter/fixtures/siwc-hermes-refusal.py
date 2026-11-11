"""Exercise unchanged native fallback with an intentionally non-dispatchable route."""
import json
import logging
from importlib import import_module
from types import SimpleNamespace
from unittest.mock import patch

fixture = globals()['fixture']
helpers = import_module('agent.agent_runtime_helpers')
providers = import_module('providers')
ProviderProfile = import_module('providers.base').ProviderProfile
httpx = fixture.httpx
http_requests = 0
sentinel = 'pshermes-siwc://openai:managed'


class RefusedProfile(ProviderProfile):
    def create_client(self, **kwargs):
        raise RuntimeError('managed authentication unavailable')


providers.register_provider(RefusedProfile(name='custom:pshermes-refusal', base_url=sentinel,
                                           api_mode='codex_responses', supports_health_check=False))


def deny_http(*args, **kwargs):
    global http_requests
    http_requests += 1
    raise AssertionError('No HTTP transport may be entered')


def primary(provider):
    agent = SimpleNamespace(provider=provider, model='gpt-6.1-sol', api_mode='codex_responses',
                            _client_log_context=lambda: 'offline refusal',
                            _build_keepalive_http_client=lambda *_a, **_k: httpx.Client())
    try:
        client = helpers.create_openai_client(agent, {'api_key': 'fixture-ambient-key', 'base_url': sentinel,
            'max_retries': 0}, reason='offline refusal', shared=False)
    except httpx.InvalidURL:
        return True
    else:
        client.close()
        return False


with patch.object(httpx.HTTPTransport, 'handle_request', deny_http), \
        patch.object(helpers, '_ra', lambda: SimpleNamespace(logger=logging.getLogger('offline'))):
    primary_refused = primary('custom:pshermes-refusal')
    missing_refused = primary('custom:pshermes-missing')
    auxiliary = import_module('agent.auxiliary_client')
    try:
        client = auxiliary._named_custom_openai_wire_client(sentinel, 'fixture-ambient-key')
    except httpx.InvalidURL:
        auxiliary_refused = True
    else:
        client.close()
        auxiliary_refused = False
    print(json.dumps({'primaryRefused': primary_refused, 'missingRefused': missing_refused,
        'auxiliaryRefused': auxiliary_refused, 'httpRequests': http_requests, 'forbidden': fixture.forbidden()}))
