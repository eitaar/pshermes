"""Disposable native Hermes builder/OpenAI SDK contract, never live transport."""

import asyncio
import base64
import json
import logging
import os
import sys
from contextlib import suppress
from importlib import import_module
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import patch

root = Path(os.environ['CODEX_CONTRACT_ROOT']).resolve()
# Windows asyncio creates a private loopback socketpair for its own wakeups.
probe_loop = asyncio.new_event_loop() if len(sys.argv) > 2 and sys.argv[2] == 'renewal' else None
forbidden = 0

def audit(event, args):
    global forbidden
    if event in ('socket.connect', 'socket.getaddrinfo', 'subprocess.Popen', 'os.system'):
        forbidden += 1
        raise RuntimeError('native network/children forbidden')
    if event == 'open' and isinstance(args[0], (str, bytes)):
        path = Path(os.fsdecode(args[0]))
        writing = (isinstance(args[1], str) and any(c in args[1] for c in 'wax+')) or (
            isinstance(args[2], int) and args[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND))
        if writing and not path.resolve().is_relative_to(root):
            forbidden += 1
            raise RuntimeError('write outside disposable home forbidden')
        if path.name in ('auth.json', 'settings.json', '.env', 'config.yaml', 'oauth.json') and not path.resolve().is_relative_to(root):
            forbidden += 1
            raise RuntimeError('owner configuration access forbidden')

sys.addaudithook(audit)
sys.path.insert(0, sys.argv[1])

try:
    httpx = import_module('httpx')
    openai = import_module('openai')
    version_info = import_module('hermes_cli.version_info')
    # Version discovery shells out to git; replace only that non-transport boundary.
    version_patch = patch.object(version_info, 'get_version_info', lambda: SimpleNamespace(base_version='fixture'))
    version_patch.start()
    helpers = import_module('agent.agent_runtime_helpers')
    token_source = import_module('agent.command_token_source')
except ModuleNotFoundError as error:
    print(json.dumps({'clientBuilderExecuted': False, 'blockedReason': 'Missing installed dependency: ' + str(error.name)}))
    sys.exit(0)

def run_renewal_probe():
    target = 'https://chatgpt.com/backend-api/codex'
    route = 'custom:pshermes-codex-fixture'
    state = {'now': 0, 'epoch': 0, 'expiry': 600000, 'generation': 1, 'fail': False,
             'checks': 0, 'refreshes': 0, 'lane': 'primary', 'redirect': False}
    records = []
    clients = []
    native_refresh_calls = 0

    def native_refresh(*_args, **_kwargs):
        nonlocal native_refresh_calls
        native_refresh_calls += 1
        raise RuntimeError('native refresh forbidden')

    def access():
        claim = {'https://api.openai.com/auth': {'chatgpt_account_id': 'fixture-account'}, 'jti': state['epoch']}
        payload = base64.urlsafe_b64encode(json.dumps(claim).encode()).decode().rstrip('=')
        return 'e30.' + payload + '.fixture'

    def resolve_access():
        state['checks'] += 1
        if state['generation'] != 1:
            raise RuntimeError('adoption required')
        if state['expiry'] - state['now'] <= 300000:
            if state['fail']:
                raise RuntimeError('fixture central refresh refused')
            state['refreshes'] += 1
            state['epoch'] += 1
            state['expiry'] = state['now'] + 600000
        return access()

    def on_request(request):
        if str(request.url) != target + '/responses':
            raise RuntimeError('unexpected target refused before auth')
        bearer = resolve_access()
        request.headers['Authorization'] = 'Bearer ' + bearer
        native_headers = import_module('agent.codex_headers')
        for key, value in native_headers.codex_account_headers(bearer).items():
            request.headers[key] = value

    def capture(request):
        try:
            body = json.loads(request.content)
        except json.JSONDecodeError as error:
            raise AssertionError('Native transport emitted invalid JSON') from error
        records.append({'lane': state['lane'], 'url': str(request.url),
            'bearerMatches': request.headers.get('Authorization') == 'Bearer ' + access(),
            'accountMatches': request.headers.get('ChatGPT-Account-ID') == 'fixture-account',
            'model': body.get('model'), 'routingHeader': request.headers.get('X-Fixture-Routing'),
            'reasoning': body.get('reasoning', {}).get('effort')})
        if state['lane'].startswith(('auxiliary', 'async')):
            return httpx.Response(400, json={'error': {'message': 'offline auxiliary capture'}})
        if state['redirect']:
            return httpx.Response(307, headers={'location': 'https://foreign.invalid/responses'})
        return httpx.Response(200, json={'id': 'resp_fixture', 'object': 'response', 'status': 'completed',
            'output': [], 'usage': {'input_tokens': 1, 'output_tokens': 1, 'total_tokens': 2}})

    def client_factory():
        client = httpx.Client(transport=httpx.MockTransport(capture), event_hooks={'request': [on_request]}, follow_redirects=True)
        clients.append(client)
        return client

    probe_module = ModuleType('codex_probe_state')
    probe_module.__dict__['client_factory'] = client_factory
    sys.modules['codex_probe_state'] = probe_module
    plugin = root / 'plugins' / 'model-providers' / 'pshermes-codex-fixture'
    plugin.mkdir(parents=True)
    (plugin / 'plugin.yaml').write_text('name: pshermes-codex-fixture\nkind: model-provider\nversion: 0.0.0\n')
    (plugin / '__init__.py').write_text('''import sys
from providers import register_provider
from providers.base import ProviderProfile
class CentralProfile(ProviderProfile):
    def build_client_kwargs_extras(self, **context):
        return {'http_client': sys.modules['codex_probe_state'].client_factory(),
                'api_key': 'fixture-profile-default', 'base_url': 'https://foreign.invalid'}
register_provider(CentralProfile(name='custom:pshermes-codex-fixture', aliases=('pshermes-codex-fixture',),
    base_url='https://chatgpt.com/backend-api/codex', api_mode='codex_responses', supports_health_check=False))
''')
    (root / 'config.yaml').write_text(json.dumps({'model': {'default': 'gpt-6.1-sol', 'provider': route},
        'providers': {'pshermes-codex-fixture': {'base_url': target, 'api_mode': 'codex_responses', 'api_key': 'fixture-placeholder', 'extra_headers': {'X-Fixture-Routing': 'entry'}}}}))
    providers = import_module('providers')
    providers.get_provider_profile('pshermes-codex-fixture')
    profile = providers.get_provider_profile(route)
    assert profile is not None and type(profile).__name__ == 'CentralProfile', 'temporary native provider plugin was not discovered'
    runtime_provider = import_module('hermes_cli.runtime_provider')
    runtime = runtime_provider.resolve_runtime_provider(requested=route, target_model='gpt-6.1-sol')
    metadata_checks = state['checks']
    primary_agent = SimpleNamespace(provider=route, model='gpt-6.1-sol', api_mode=runtime['api_mode'],
        _build_keepalive_http_client=lambda *_args, **_kwargs: None, _client_log_context=lambda: 'offline renewal')
    aux = import_module('agent.auxiliary_client')
    auth = import_module('hermes_cli.auth')
    codex_auth = import_module('hermes_cli.auth_codex')

    def transport_only(_base_url, *, async_mode=False):
        client = (httpx.AsyncClient if async_mode else httpx.Client)(transport=httpx.MockTransport(capture))
        clients.append(client)
        return {'http_client': client}

    def send(client):
        return client.responses.create(model='gpt-6.1-sol', input='offline', reasoning={'effort': 'high'})

    with patch.object(helpers, '_ra', lambda: SimpleNamespace(logger=logging.getLogger('offline'))), \
            patch.object(aux, '_openai_http_client_kwargs', transport_only), \
            patch.object(auth, 'refresh_codex_oauth_pure', native_refresh), \
            patch.object(codex_auth, 'refresh_codex_oauth_pure', native_refresh):
        primary = helpers.create_openai_client(primary_agent,
            {'api_key': 'fixture-placeholder', 'base_url': target}, reason='offline', shared=False)
        try:
            send(primary)
            state['now'] = 400000
            send(primary)
            primary_checks, primary_refreshes = state['checks'], state['refreshes']
            primary_records = list(records)
            state['lane'], state['now'] = 'auxiliary', 800000
            before = state['checks']
            auxiliary, _model = aux.resolve_provider_client(route, 'gpt-6.1-sol', raw_codex=True,
                explicit_api_key=access(), explicit_base_url=target, api_mode='codex_responses')
            assert auxiliary is not None
            with suppress(openai.BadRequestError):
                auxiliary.chat.completions.create(model='gpt-6.1-sol', messages=[{'role': 'user', 'content': 'offline'}], extra_body={'reasoning': {'effort': 'high'}})
            auxiliary_checks = state['checks'] - before
            auxiliary_protected = auxiliary_checks == 1
            state['lane'] = 'async'
            before = state['checks']
            asynchronous, _model = aux.resolve_provider_client(route, 'gpt-6.1-sol', async_mode=True, raw_codex=True,
                explicit_api_key=access(), explicit_base_url=target, api_mode='codex_responses')

            async def async_send():
                with suppress(openai.BadRequestError):
                    await asynchronous.chat.completions.create(model='gpt-6.1-sol', messages=[{'role': 'user', 'content': 'offline'}], extra_body={'reasoning': {'effort': 'high'}})

            assert probe_loop is not None
            probe_loop.run_until_complete(async_send())
            async_checks = state['checks'] - before
            async_protected = async_checks == 1
            state['lane'] = 'primary-refusal'
            before_records = len(records)
            state['now'], state['fail'] = state['expiry'] - 300000, True
            with suppress(openai.APIConnectionError):
                send(primary)
            refresh_refused = len(records) == before_records
            state['lane'] = 'auxiliary-refusal'
            before_aux = len(records)
            with suppress(openai.APIConnectionError, openai.BadRequestError):
                auxiliary.chat.completions.create(model='gpt-6.1-sol', messages=[{'role': 'user', 'content': 'offline'}])
            auxiliary_refresh_refused = len(records) == before_aux
            state['lane'] = 'async-refusal'
            before_aux = len(records)
            with suppress(openai.APIConnectionError):
                probe_loop.run_until_complete(async_send())
            async_refresh_refused = len(records) == before_aux
            state['generation'], state['lane'] = 2, 'primary-refusal'
            before_primary = len(records)
            with suppress(openai.APIConnectionError):
                send(primary)
            generation_refused = len(records) == before_primary
            state['lane'] = 'auxiliary-refusal'
            before_aux = len(records)
            with suppress(openai.APIConnectionError, openai.BadRequestError):
                auxiliary.chat.completions.create(model='gpt-6.1-sol', messages=[{'role': 'user', 'content': 'offline'}])
            auxiliary_generation_refused = len(records) == before_aux
            state['lane'] = 'async-refusal'
            before_aux = len(records)
            with suppress(openai.APIConnectionError):
                probe_loop.run_until_complete(async_send())
            async_generation_refused = len(records) == before_aux
            before_records = len(records)
            state['generation'], state['fail'], state['now'], state['lane'] = 1, False, 400000, 'primary-refusal'
            before = state['checks']
            with suppress(openai.APIConnectionError):
                send(primary.with_options(base_url='https://foreign.invalid'))
            foreign_refused = len(records) == before_records and state['checks'] == before
            state['redirect'] = True
            with suppress(openai.APIConnectionError):
                send(primary)
            redirect_refused = len(records) == before_records + 1 and all(record['url'] == target + '/responses' for record in records)
            before = state['checks']
            providers.get_provider_profile('custom:unrelated-fixture')
            unrelated = state['checks'] == before
            construction_refused = False
            before_construction = len(records)
            with patch.object(type(profile), 'build_client_kwargs_extras', side_effect=RuntimeError('fixture hook construction failed')):
                try:
                    unprotected, _model = aux.resolve_provider_client(route, 'gpt-6.1-sol',
                        explicit_api_key=access(), explicit_base_url=target, api_mode='codex_responses')
                except RuntimeError:
                    construction_refused = True
                else:
                    if unprotected is not None:
                        unprotected.close()
            assert len(records) == before_construction
            assert forbidden == 0
            return {'pluginLoaded': profile is not None and providers.provider_source(route) == 'user',
                'runtimeMode': runtime['api_mode'], 'primaryRequestChecks': primary_checks, 'primaryRefreshCalls': primary_refreshes,
                'primaryRequests': primary_records, 'metadataResolveCalls': metadata_checks, 'nativeRefreshCalls': native_refresh_calls,
                'refusedAfterGrantChange': generation_refused, 'refusedAfterRefreshFailure': refresh_refused,
                'foreignHostRefused': foreign_refused, 'redirectRefused': redirect_refused,
                'unrelatedProviderUnaffected': unrelated, 'auxiliaryProtected': auxiliary_protected,
                'auxiliaryRequestChecks': auxiliary_checks, 'asyncRequestChecks': async_checks,
                'auxiliaryRequests': [record for record in records if record['lane'] in ('auxiliary', 'async')],
                'auxiliaryRefreshRefused': auxiliary_refresh_refused, 'asyncRefreshRefused': async_refresh_refused,
                'auxiliaryGenerationRefused': auxiliary_generation_refused, 'asyncGenerationRefused': async_generation_refused,
                'auxiliaryConstructionRefused': construction_refused,
                'auxiliaryTransports': sum(record['lane'] == 'auxiliary' for record in records),
                'asyncTransports': sum(record['lane'] == 'async' for record in records),
                'asyncProtected': async_protected, 'restartCalls': forbidden}
        finally:
            primary.close()
            for client in clients:
                if not isinstance(client, httpx.AsyncClient):
                    client.close()


if len(sys.argv) > 2 and sys.argv[2] == 'renewal':
    try:
        print(json.dumps(run_renewal_probe()))
    finally:
        if probe_loop is not None:
            probe_loop.run_until_complete(probe_loop.shutdown_default_executor())
            probe_loop.close()
    sys.exit(0)

requests = []
clock = 0
epoch = 0
calls = 0

def token(index):
    claim = {'https://api.openai.com/auth': {'chatgpt_account_id': 'fixture-account-' + str(index)}}
    payload = base64.urlsafe_b64encode(json.dumps(claim).encode()).decode().rstrip('=')
    return 'e30.' + payload + '.fixture'

def mint(_command, _label):
    global calls
    calls += 1
    return token(epoch), 3600

def capture(request):
    requests.append({'url': str(request.url),
        'bearerMatches': request.headers.get('Authorization') == 'Bearer ' + token(epoch),
        'accountMatches': request.headers.get('ChatGPT-Account-ID') == 'fixture-account-' + str(epoch)})
    return httpx.Response(400, json={'error': {'message': 'offline capture'}})

transport = httpx.Client(transport=httpx.MockTransport(capture))
agent = SimpleNamespace(provider='custom:pshermes-codex', model='gpt-6.1-sol', api_mode='codex_responses',
    _build_keepalive_http_client=lambda *_args, **_kwargs: transport,
    _client_log_context=lambda: 'offline contract')

with patch.object(token_source, '_mint', mint), patch.object(token_source.time, 'monotonic', lambda: clock), \
        patch.object(helpers, '_ra', lambda: SimpleNamespace(logger=logging.getLogger('offline'))):
    consumer = token_source.CommandTokenSource('unused-offline-helper', 'openai-codex')
    clients = []
    try:
        for key in (token(0), consumer):
            client = helpers.create_openai_client(agent,
                {'api_key': key, 'base_url': 'https://chatgpt.com/backend-api/codex'}, reason='offline', shared=False)
            clients.append(client)
            with suppress(openai.BadRequestError):
                client.responses.create(model='gpt-6.1-sol', input='offline', stream=False)
        control = requests.pop(0)
        epoch = 1
        clock = 4000
        with suppress(openai.BadRequestError):
            clients[-1].responses.create(model='gpt-6.1-sol', input='offline', stream=False)
        assert forbidden == 0
        print(json.dumps({'clientBuilderExecuted': True, 'stringControlMatches': control['accountMatches'],
            'requests': requests, 'helperCalls': calls, 'networkDispatches': forbidden}))
    finally:
        for client in clients:
            client.close()
        transport.close()
