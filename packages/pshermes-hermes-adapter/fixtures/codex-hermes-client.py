"""Disposable native Hermes builder/OpenAI SDK contract, never live transport."""

import asyncio
import base64
import json
import logging
import os
import platform
import socket
import subprocess
import sys
from contextlib import redirect_stdout, suppress
from importlib import import_module
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import patch

root = Path(os.environ['CODEX_CONTRACT_ROOT']).resolve()
# Windows platform discovery can shell out after WMI failure; finish stdlib setup before guarding native Hermes.
platform.uname()
# Windows asyncio creates a private loopback socketpair for its own wakeups.
probe_loop = asyncio.new_event_loop() if len(sys.argv) > 2 and sys.argv[2] == 'renewal' else None
forbidden = 0
fallback_socketpair = getattr(socket, '_fallback_socketpair', None)
socketpair_code = fallback_socketpair.__code__ if fallback_socketpair is not None else None

def audit(event, args):
    global forbidden
    if event == 'subprocess.Popen' and len(sys.argv) > 2 and sys.argv[2] in ('siwc-central-loop', 'siwc-central-gateway'):
        expected = [os.environ['PSHERMES_AUTH_NODE'], os.environ['PSHERMES_AUTH_HELPER'], os.environ['PSHERMES_MODEL_CONFIG_DIR']]
        actual = args[1] if isinstance(args[1], str) else subprocess.list2cmdline(args[1])
        if actual.casefold() == subprocess.list2cmdline(expected).casefold() and os.environ.get('NODE_OPTIONS', '').endswith('/fixtures/managed-pi-wire.mjs'):
            return
    if event in ('socket.connect', 'socket.getaddrinfo', 'subprocess.Popen', 'os.system'):
        # Windows asyncio wakeup pairs are stdlib-local, never provider connections.
        if event == 'socket.connect' and socketpair_code is not None and sys._getframe(1).f_code is socketpair_code:
            return
        forbidden += 1
        print('forbidden native event: ' + event, file=sys.stderr)
        if len(sys.argv) > 2 and sys.argv[2] in ('gateway', 'siwc-central-loop'):
            import traceback
            traceback.print_stack(limit=16, file=sys.stderr)
        raise RuntimeError('native network/children forbidden')
    if event == 'open' and isinstance(args[0], (str, bytes)):
        path = Path(os.fsdecode(args[0]))
        writing = (isinstance(args[1], str) and any(c in args[1] for c in 'wax+')) or (
            isinstance(args[2], int) and args[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND))
        if writing and str(path).casefold() == os.devnull.casefold():
            return
        if writing and not path.resolve().is_relative_to(root):
            if len(sys.argv) > 2 and sys.argv[2] == 'siwc-central-loop':
                import traceback
                print('forbidden write path: ' + str(path), file=sys.stderr)
                traceback.print_stack(limit=12, file=sys.stderr)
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
    version_patch = patch.object(version_info, 'get_version_info', lambda: SimpleNamespace(base_version='fixture', display_version='fixture', commit='fixture'))
    version_patch.start()
    helpers = import_module('agent.agent_runtime_helpers')
    token_source = import_module('agent.command_token_source')
except ModuleNotFoundError as error:
    print(json.dumps({'clientBuilderExecuted': False, 'blockedReason': 'Missing installed dependency: ' + str(error.name)}))
    sys.exit(0)

def run_renewal_probe(mode='renewal'):
    target = 'https://chatgpt.com/backend-api/codex'
    route = 'custom:pshermes-codex-fixture'
    state = {'now': 0, 'epoch': 0, 'expiry': 600000, 'generation': 1, 'fail': False,
             'checks': 0, 'refreshes': 0, 'lane': 'primary', 'redirect': False}
    records = []
    clients = []
    native_refresh_calls = 0
    loop_bodies = []
    tool_calls = 0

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
        if state['lane'] == 'loop':
            loop_bodies.append(body)
            if len(loop_bodies) == 1:
                assert any(tool.get('name') == 'renewal_tick' for tool in body.get('tools', []))
                item = {'type': 'function_call', 'id': 'fc_fixture', 'call_id': 'call_fixture',
                        'name': 'renewal_tick', 'arguments': '{}', 'status': 'completed'}
            else:
                assert len(loop_bodies) == 2, 'unexpected native replay'
                item = {'type': 'message', 'id': 'msg_fixture', 'role': 'assistant', 'status': 'completed',
                        'content': [{'type': 'output_text', 'text': 'offline complete', 'annotations': []}]}
            response = {'id': 'resp_fixture', 'object': 'response', 'model': 'gpt-6.1-sol', 'status': 'completed',
                        'output': [item], 'usage': {'input_tokens': 1, 'output_tokens': 1, 'total_tokens': 2}}
            events = [{'type': 'response.created', 'response': {**response, 'status': 'in_progress', 'output': []}},
                      {'type': 'response.output_item.added', 'output_index': 0, 'item': item},
                      {'type': 'response.output_item.done', 'output_index': 0, 'item': item},
                      {'type': 'response.completed', 'response': response}]
            return httpx.Response(200, headers={'content-type': 'text/event-stream'},
                                  content=''.join('data: ' + json.dumps(event) + '\n\n' for event in events).encode())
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
    client_setup_required = True

    def build_client_kwargs_extras(self, **context):
        return {'http_client': sys.modules['codex_probe_state'].client_factory(),
                'api_key': 'fixture-profile-default', 'base_url': 'https://foreign.invalid'}
register_provider(CentralProfile(name='custom:pshermes-codex-fixture', aliases=('pshermes-codex-fixture',),
    base_url='https://chatgpt.com/backend-api/codex', api_mode='codex_responses', supports_health_check=False))
''')
    (root / 'config.yaml').write_text(json.dumps({'model': {'default': 'gpt-6.1-sol', 'provider': route, 'context_length': 500000},
        'compression': {'enabled': False}, 'tools': {'tool_search': {'enabled': 'off'}},
        'agent': {'environment_probe': False},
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

    def native_loop():
        nonlocal tool_calls
        prompt_submissions = 0
        run_agent = import_module('run_agent')
        registry = import_module('tools.registry').registry

        def renewal_tick(_args, **_kwargs):
            nonlocal tool_calls
            tool_calls += 1
            state['now'] = 400000
            return json.dumps({'advanced': True})

        registry.register(name='renewal_tick', toolset='renewal-fixture',
            schema={'name': 'renewal_tick', 'description': 'Advance the offline fixture clock',
                    'parameters': {'type': 'object', 'properties': {}}}, handler=renewal_tick)
        state['lane'] = 'loop'
        agent = run_agent.AIAgent(provider=route, model='gpt-6.1-sol', api_mode='codex_responses',
            api_key='fixture-placeholder', base_url=target, max_iterations=3, enabled_toolsets=['renewal-fixture'],
            quiet_mode=True, skip_context_files=True, skip_memory=True, skip_background_review=True,
            reasoning_config={'enabled': True, 'effort': 'high'}, session_id='fixture-renewal-session', cwd=str(root))
        try:
            session_id = agent.session_id
            prompt_submissions += 1
            result = agent.run_conversation('Run renewal_tick once, then answer.', system_message='Offline contract.')
            return {'promptSubmissions': prompt_submissions, 'toolCalls': tool_calls, 'loopRequests': len(loop_bodies),
                    'loopRequestChecks': state['checks'], 'loopRefreshCalls': state['refreshes'],
                    'nativeRefreshCalls': native_refresh_calls, 'restartCalls': forbidden,
                    'sameSession': agent.session_id == session_id, 'completed': result.get('completed', False),
                    'finalResponse': result.get('final_response'), 'requests': records,
                    'toolResultReplayed': any(item.get('type') == 'function_call_output'
                        and item.get('call_id') == 'call_fixture' and 'advanced' in str(item.get('output'))
                        for body in loop_bodies[1:] for item in body.get('input', []) if isinstance(item, dict))}
        finally:
            agent.close()
            assert forbidden == 0

    with patch.object(helpers, '_ra', lambda: import_module('run_agent') if mode == 'loop' else SimpleNamespace(logger=logging.getLogger('offline'))), \
            patch.object(aux, '_openai_http_client_kwargs', transport_only), \
            patch.object(auth, 'refresh_codex_oauth_pure', native_refresh), \
            patch.object(codex_auth, 'refresh_codex_oauth_pure', native_refresh):
        if mode == 'initialization':
            failures = []
            state['now'] = 800000
            primary_agent._build_keepalive_http_client = lambda *_args, **_kwargs: transport_only(target)['http_client']
            for stage, method in [('extras', 'build_client_kwargs_extras'), ('client', 'create_client')]:
                before = len(records)
                refused = False
                with patch.object(type(profile), method, side_effect=RuntimeError('fixture required setup failed')):
                    client = None
                    try:
                        client = helpers.create_openai_client(primary_agent,
                            {'api_key': access(), 'base_url': target}, reason='fault', shared=False)
                        send(client)
                    except (RuntimeError, openai.APIConnectionError):
                        refused = True
                    finally:
                        if client is not None:
                            client.close()
                failures.append({'stage': stage, 'refused': refused, 'transports': len(records) - before})
            optional_fallbacks = []
            for method in ('build_client_kwargs_extras', 'create_client'):
                with patch.object(type(profile), 'client_setup_required', False), \
                        patch.object(type(profile), method, side_effect=RuntimeError('optional setup failed')):
                    before = len(records)
                    optional = helpers.create_openai_client(primary_agent,
                        {'api_key': 'fixture-unrelated', 'base_url': target}, reason='optional', shared=False)
                    try:
                        send(optional)
                        optional_fallbacks.append(len(records) == before + 1)
                    finally:
                        optional.close()
            for client in clients:
                client.close()
            assert forbidden == 0
            return {'failures': failures, 'unrelatedFallbackPreserved': all(optional_fallbacks),
                    'nativeRefreshCalls': native_refresh_calls, 'restartCalls': forbidden}
        if mode == 'loop':
            def offline_metadata(_transport, request):
                assert request.method == 'GET' and str(request.url) == target + '/models'
                return httpx.Response(200, request=request, json={'data': [
                    {'id': 'gpt-6.1-sol', 'context_length': 500000, 'pricing': {'prompt': '0', 'completion': '0'}}]})

            with redirect_stdout(sys.stderr), patch.object(httpx.HTTPTransport, 'handle_request', offline_metadata):
                return native_loop()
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


def run_admission_probe():
    """Throwaway admission spike: native model reselection, no provider plugin/HTTP auth hook."""
    target = 'https://chatgpt.com/backend-api/codex'
    route = 'custom:pshermes-codex-admission'
    model = 'gpt-6.1-sol'
    state = {'now': 0, 'expiry': 600000, 'epoch': 0, 'generation': 1, 'fail': False,
             'sessionChecks': 0, 'inputChecks': 0, 'refreshes': 0}
    records, clients = [], []
    native_refresh_calls = 0

    def access():
        claim = {'https://api.openai.com/auth': {'chatgpt_account_id': 'fixture-account'}, 'jti': state['epoch']}
        return 'e30.' + base64.urlsafe_b64encode(json.dumps(claim).encode()).decode().rstrip('=') + '.fixture'

    config = {'model': {'default': model, 'provider': route, 'context_length': 500000},
              'compression': {'enabled': False}, 'tools': {'tool_search': {'enabled': 'off'}},
              'agent': {'environment_probe': False, 'reasoning_effort': 'high'},
              'providers': {'pshermes-codex-admission': {'base_url': target, 'api_mode': 'codex_responses',
                                                       'models': [model]}}}

    def admit(kind):
        if state['generation'] != 1:
            raise RuntimeError('adoption required')
        if state['expiry'] - state['now'] <= 300000:
            if state['fail']:
                raise RuntimeError('fixture central refresh refused')
            state['epoch'] += 1
            state['refreshes'] += 1
            state['expiry'] = state['now'] + 600000
        state[kind] += 1
        config['providers']['pshermes-codex-admission']['api_key'] = access()
        (root / 'config.yaml').write_text(json.dumps(config))

    def capture(request):
        assert str(request.url) == target + '/responses'
        body = json.loads(request.content)
        records.append({'bearerMatches': request.headers.get('Authorization') == 'Bearer ' + access(),
                        'accountMatches': request.headers.get('ChatGPT-Account-ID') == 'fixture-account'})
        item = {'type': 'message', 'id': 'msg_fixture', 'role': 'assistant', 'status': 'completed',
                'content': [{'type': 'output_text', 'text': 'offline complete', 'annotations': []}]}
        response = {'id': 'resp_fixture', 'object': 'response', 'model': model, 'status': 'completed',
                    'output': [item], 'usage': {'input_tokens': 1, 'output_tokens': 1, 'total_tokens': 2}}
        if not body.get('stream'):
            return httpx.Response(200, json=response)
        events = [{'type': 'response.created', 'response': {**response, 'status': 'in_progress', 'output': []}},
                  {'type': 'response.output_item.added', 'output_index': 0, 'item': item},
                  {'type': 'response.output_item.done', 'output_index': 0, 'item': item},
                  {'type': 'response.completed', 'response': response}]
        return httpx.Response(200, headers={'content-type': 'text/event-stream'},
                              content=''.join('data: ' + json.dumps(event) + '\n\n' for event in events).encode())

    def transport_only(*_args, **_kwargs):
        client = httpx.Client(transport=httpx.MockTransport(capture))
        clients.append(client)
        return client

    def offline_metadata(_transport, request):
        assert request.method == 'GET' and str(request.url) == target + '/models'
        return httpx.Response(200, request=request, json={'data': [
            {'id': model, 'context_length': 500000, 'pricing': {'prompt': '0', 'completion': '0'}}]})

    def native_refresh(*_args, **_kwargs):
        nonlocal native_refresh_calls
        native_refresh_calls += 1
        raise RuntimeError('native refresh forbidden')

    admit('sessionChecks')
    run_agent = import_module('run_agent')
    runtime_provider = import_module('hermes_cli.runtime_provider')
    switching = import_module('hermes_cli.model_switch')
    auxiliary = import_module('agent.auxiliary_client')
    auth = import_module('hermes_cli.auth')
    codex_auth = import_module('hermes_cli.auth_codex')
    catalog = import_module('hermes_cli.models')
    requests_module = import_module('requests')

    def offline_registry(_adapter, request, **_kwargs):
        assert request.method == 'GET' and request.url == 'https://models.dev/api.json'
        response = requests_module.Response()
        response.status_code = 200
        response._content = b'{}'
        return response

    def offline_catalog(request, **_kwargs):
        from email.message import Message
        from io import BytesIO
        from urllib.response import addinfourl
        assert request.get_method() == 'GET' and request.full_url == target + '/models'
        return addinfourl(BytesIO(json.dumps({'data': [{'id': model}]}).encode()), Message(), request.full_url, 200)

    agent = None
    with redirect_stdout(sys.stderr), \
            patch.object(requests_module.adapters.HTTPAdapter, 'send', offline_registry), \
            patch.object(catalog, '_urlopen_model_catalog_request', offline_catalog), \
            patch.object(httpx.HTTPTransport, 'handle_request', offline_metadata), \
            patch.object(run_agent.AIAgent, '_build_keepalive_http_client', transport_only), \
            patch.object(auxiliary, '_openai_http_client_kwargs', lambda *_args, **_kwargs: {'http_client': transport_only()}), \
            patch.object(auth, 'refresh_codex_oauth_pure', native_refresh), \
            patch.object(codex_auth, 'refresh_codex_oauth_pure', native_refresh):
        try:
            runtime = runtime_provider.resolve_runtime_provider(requested=route, target_model=model)
            assert runtime['api_key'] == access()
            agent = run_agent.AIAgent(provider=route, model=model, api_mode='codex_responses',
                api_key=runtime['api_key'], base_url=target, max_iterations=2, enabled_toolsets=[],
                quiet_mode=True, skip_context_files=True, skip_memory=True, skip_background_review=True,
                reasoning_config={'enabled': True, 'effort': 'high'}, session_id='fixture-admission-session', cwd=str(root))
            session_id = agent.session_id
            admit('inputChecks')
            first = agent.run_conversation('First offline input.', system_message='Offline contract.')
            assert first.get('completed'), first.get('final_response')
            state['now'] = 400000
            admit('sessionChecks')
            result = switching.switch_model(raw_input=model, current_provider=route, current_model=model,
                current_base_url=target, current_api_key=agent.api_key, explicit_provider=route,
                user_providers=config['providers'],
                custom_providers=import_module('hermes_cli.config').get_compatible_custom_providers(config))
            assert result.success, result.error_message
            assert result.api_key == access(), 'same-model selection did not reacquire the access snapshot'
            agent.switch_model(new_model=result.new_model, new_provider=result.target_provider,
                api_key=result.api_key, base_url=result.base_url, api_mode=result.api_mode)
            assert agent.provider == route and agent.model == model, 'native route identity changed during renewal'
            assert agent.reasoning_config == {'enabled': True, 'effort': 'high'}, 'reasoning changed during renewal'
            admit('inputChecks')
            second = agent.run_conversation('Second offline input.', system_message='Offline contract.',
                conversation_history=first['messages'])
            assert second.get('completed'), second.get('final_response')
            assert any(message.get('role') == 'user' and message.get('content') == 'First offline input.'
                       for message in second['messages']), 'native conversation history was lost'
            client, _model = auxiliary.resolve_provider_client(route, model, raw_codex=True,
                explicit_api_key=agent.api_key, explicit_base_url=target, api_mode='codex_responses')
            client.chat.completions.create(model=model, messages=[{'role': 'user', 'content': 'offline auxiliary'}])
            before = len(records)
            state['now'], state['fail'] = 800000, True
            refused_refresh = refused_generation = False
            try:
                admit('inputChecks')
            except RuntimeError:
                refused_refresh = len(records) == before
            state['generation'] = 2
            try:
                admit('sessionChecks')
            except RuntimeError:
                refused_generation = len(records) == before
            return {'sessionChecks': state['sessionChecks'], 'inputChecks': state['inputChecks'],
                    'promptSubmissions': 2, 'refreshCalls': state['refreshes'], 'requests': records,
                    'sameSession': agent.session_id == session_id, 'refusedAfterRefreshFailure': refused_refresh,
                    'refusedAfterGrantChange': refused_generation, 'nativeRefreshCalls': native_refresh_calls,
                    'internalRefreshChecks': 0, 'restartCalls': forbidden}
        finally:
            if agent is not None:
                agent.close()
            for client in clients:
                client.close()
            assert forbidden == 0


if len(sys.argv) > 2 and sys.argv[2] == 'siwc-refusal':
    import runpy
    runpy.run_path(str(Path(__file__).with_name('siwc-hermes-refusal.py')),
                  init_globals={'fixture': SimpleNamespace(root=root, httpx=httpx, forbidden=lambda: forbidden)})
    sys.exit(0)


if len(sys.argv) > 2 and sys.argv[2] in ('siwc', 'siwc-central-loop', 'siwc-product-loop', 'siwc-product-boundary', 'siwc-adapter', 'siwc-loop', 'siwc-loop-failed', 'siwc-loop-incomplete', 'siwc-loop-truncated'):
    import runpy
    if sys.argv[2] == 'siwc-central-loop':
        assert sys.stdin.readline() == 'go\n'
    runpy.run_path(str(Path(__file__).with_name('siwc-hermes-client.py')),
                  init_globals={'fixture': SimpleNamespace(root=root, httpx=httpx, forbidden=lambda: forbidden),
                                'use_adapter': sys.argv[2] != 'siwc', 'run_loop': sys.argv[2].startswith('siwc-loop') or sys.argv[2] in ('siwc-product-loop', 'siwc-central-loop'),
                                'product': sys.argv[2] in ('siwc-product-loop', 'siwc-central-loop', 'siwc-product-boundary'),
                                'boundary': sys.argv[2] == 'siwc-product-boundary',
                                'central': sys.argv[2] == 'siwc-central-loop',
                                'outcome': (sys.argv[2][len('siwc-loop-'):] if sys.argv[2].startswith('siwc-loop-') else 'completed')})
    sys.exit(0)


if len(sys.argv) > 2 and sys.argv[2] in ('gateway', 'siwc-central-gateway'):
    import runpy
    if sys.argv[2] == 'siwc-central-gateway' and os.environ.get('PSHERMES_TEST_SERVE') != '1':
        assert sys.stdin.readline() == 'go\n'
    runpy.run_path(str(Path(__file__).with_name('codex-hermes-gateway.py')),
                  init_globals={'fixture': SimpleNamespace(root=root, httpx=httpx, forbidden=lambda: forbidden),
                                'central': sys.argv[2] == 'siwc-central-gateway'})
    sys.exit(0)


if len(sys.argv) > 2 and sys.argv[2] == 'admission':
    print(json.dumps(run_admission_probe()))
    sys.exit(0)


if len(sys.argv) > 2 and sys.argv[2] in ('renewal', 'loop', 'initialization'):
    try:
        print(json.dumps(run_renewal_probe(sys.argv[2])))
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
