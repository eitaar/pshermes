"""SIWC construction/native-loop probes inside the existing audited Python child."""

import json
import logging
import sys
from contextlib import ExitStack, contextmanager, redirect_stdout
from copy import deepcopy
from importlib import import_module
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

fixture: SimpleNamespace = globals()['fixture']
httpx = fixture.httpx
helpers = import_module('agent.agent_runtime_helpers')
transport_module = import_module('agent.transports.codex')
openai = import_module('openai')
auth = import_module('hermes_cli.auth')
codex_auth = import_module('hermes_cli.auth_codex')
records = []
native_requests = []
native_refresh_calls = 0
central = globals().get('central', False)
access = 'fixture-access' if central else 'fixture-siwc-access-only'
target = 'https://api.openai.com/v1'
use_adapter = globals().get('use_adapter', False)
run_loop = globals().get('run_loop', False)
outcome = globals().get('outcome', 'completed')
tool_calls = 0
product = globals().get('product', False)
leases = {'begun': 0, 'finished': 0, 'uncertain': 0}
provider = 'pshermes-siwc-fixture' if use_adapter else 'openai'
profile = None
module = None
if use_adapter:
    plugin = fixture.root / 'plugins' / 'model-providers' / provider
    plugin.mkdir(parents=True)
    (plugin / 'plugin.yaml').write_text('name: pshermes-siwc-fixture\nkind: model-provider\nversion: 0.0.0\n')
    source = Path(__file__).parent.parent / 'src' / 'hermes-siwc-provider.py' if product else Path(__file__).with_name('siwc-hermes-provider.py')
    (plugin / '__init__.py').write_text(source.read_text())
    profile = import_module('providers').get_provider_profile(provider)
    if product:
        profile = import_module('providers').get_provider_profile('custom:openai')
        provider = 'custom:openai'
        module = sys.modules[type(profile).__module__]
        class Lease:
            access_token = access
            def __init__(self):
                leases['begun'] += 1
            def finish(self):
                leases['finished'] += 1
            def uncertain(self):
                leases['uncertain'] += 1
        if not central:
            patch.object(module, 'open_lease', Lease).start()
    assert profile is not None, 'native provider discovery must load the fixture extension'


if globals().get('boundary'):
    assert profile is not None and module is not None
    results = []
    def rejected_http(_transport, request):
        records.append({'url': str(request.url)})
        return httpx.Response(401, request=request, json={'error': {'message': access}})
    valid = {'model': 'gpt-6.1-sol', 'input': [{'role': 'user', 'content': 'offline'}], 'stream': True, 'store': False}
    bad = [{field: True} for field in ('background', 'conversation', 'max_tool_calls', 'metadata',
           'moderation', 'multi_agent', 'prompt', 'safety_identifier', 'top_logprobs', 'top_p', 'truncation', 'user')]
    bad += [{'extra_body': {field: value}} for field, value in [('store', True), ('stream', False), ('metadata', {})]]
    with patch.object(httpx.HTTPTransport, 'handle_request', rejected_http):
        for changes in bad:
            client = profile.create_client(base_url=module.SENTINEL)
            before = (len(records), leases['begun'])
            refused = False
            try:
                client.responses.create(**{**valid, **changes})
            except Exception:
                refused = True
            results.append(refused and before == (len(records), leases['begun']))
            client.close()
        before = dict(leases)
        count = len(records)
        client = profile.create_client(base_url=module.SENTINEL)
        error = ''
        try:
            client.responses.create(**valid)
        except Exception as exception:
            error = str(exception)
        client.close()
    print(json.dumps({'invalidRefusedBeforeLeaseAndHttp': results, 'http401Requests': len(records) - count,
                      'http401Finished': leases['finished'] - before['finished'],
                      'http401Uncertain': leases['uncertain'] - before['uncertain'],
                      'redacted': access not in error, 'forbidden': fixture.forbidden()}))
    sys.exit(0)


def native_refresh(*_args, **_kwargs):
    global native_refresh_calls
    native_refresh_calls += 1
    raise RuntimeError('native credential refresh forbidden')


@contextmanager
def observe_provider():
    with ExitStack() as stack:
        if use_adapter:
            responses_type = sys.modules[type(profile).__module__].PlanResponses

            def observe(method, original):
                def call(self, **kwargs):
                    before = deepcopy(kwargs)

                    def body_snapshot():
                        # SDK transport controls/headers are not model-body fields.
                        return json.loads(json.dumps({key: value for key, value in kwargs.items()
                                                      if key not in ('extra_headers', 'timeout')}))

                    observation = {'method': method, 'before': body_snapshot()}
                    native_requests.append(observation)
                    try:
                        return original(self, **kwargs)
                    finally:
                        observation['after'] = body_snapshot()
                        assert kwargs == before, 'Provider must not mutate incoming native kwargs'
                return call

            for method in ('create', 'stream'):
                original = getattr(responses_type, method)
                stack.enter_context(patch.object(responses_type, method, observe(method, original)))
        yield


def capture(request):
    try:
        body = json.loads(request.content)
    except ValueError as error:
        raise RuntimeError('native synthetic request is not valid JSON') from error
    records.append({'url': str(request.url), 'bearerMatches': request.headers.get('Authorization') == 'Bearer ' + ('fixture-access-renewed' if central and (fixture.root / 'clock-step').exists() else access),
                    'body': body})
    if not run_loop:
        return httpx.Response(400, json={'error': {'message': 'offline request construction capture'}})
    assert len(records) <= 6, 'unexpected native retry/replay'
    failing = len(records) > 1 and outcome != 'completed'
    text = 'uncommitted synthetic output' if failing else ('first synthetic reply' if len(records) == 1 else 'offline complete')
    item = ({'type': 'function_call', 'id': 'fc_fixture', 'call_id': 'call_fixture',
             'name': 'fixture_tick', 'arguments': '{}', 'status': 'completed'} if len(records) == 2 and not failing else
            {'type': 'message', 'id': 'msg_' + str(len(records)), 'role': 'assistant', 'status': 'completed',
             'content': [{'type': 'output_text', 'text': text, 'annotations': []}]})
    response = {'id': 'resp_' + str(len(records)), 'object': 'response', 'model': 'gpt-6.1-sol',
                'status': 'completed', 'output': [item], 'usage': {'input_tokens': 1, 'output_tokens': 1, 'total_tokens': 2}}
    events = [{'type': 'response.created', 'response': {**response, 'status': 'in_progress', 'output': []}},
              {'type': 'response.output_item.added', 'output_index': 0, 'item': item},
              {'type': 'response.output_item.done', 'output_index': 0, 'item': item}]
    if not failing:
        events.append({'type': 'response.completed', 'response': response})
    elif outcome != 'truncated':
        events.append({'type': 'response.' + outcome, 'response': {**response, 'status': outcome,
                       'error': {'code': 'subscription_sharing_workplace_individual_usage_limit_exceeded',
                                 'message': 'Synthetic usage limit'} if outcome == 'failed' else None,
                       'incomplete_details': {'reason': 'max_output_tokens'} if outcome == 'incomplete' else None}})
    return httpx.Response(200, headers={'content-type': 'text/event-stream'},
                          content=''.join('data: ' + json.dumps(event) + '\n\n' for event in events).encode())


def native_loop():
    global tool_calls
    (fixture.root / 'config.yaml').write_text(json.dumps({
        'model': {'default': 'gpt-6.1-sol', 'provider': provider, 'context_length': 500000},
        'compression': {'enabled': False}, 'tools': {'tool_search': {'enabled': 'off'}},
        'agent': {'environment_probe': False},
        'providers': {provider: {'base_url': target, 'api_mode': 'codex_responses', 'api_key': access}},
    }))
    registry = import_module('tools.registry').registry

    def fixture_tick(_args, **_kwargs):
        global tool_calls
        tool_calls += 1
        if central:
            (fixture.root / 'clock-step').write_text('fixture tool ran')
        return json.dumps({'result': 'fixture tool ran'})

    registry.register(name='fixture_tick', toolset='siwc-fixture',
                      schema={'name': 'fixture_tick', 'description': 'A local synthetic tool.',
                              'parameters': {'type': 'object', 'properties': {}}}, handler=fixture_tick)

    def offline_http(_transport, request):
        if request.method == 'GET':
            assert str(request.url) in (target + '/models', 'https://models.dev/api.json')
            return httpx.Response(200, request=request, json={'data': [
                {'id': 'gpt-6.1-sol', 'context_length': 500000, 'pricing': {'prompt': '0', 'completion': '0'}}]})
        return capture(request)

    with redirect_stdout(sys.stderr), patch.object(httpx.HTTPTransport, 'handle_request', offline_http), \
            patch.object(auth, 'refresh_codex_oauth_pure', native_refresh), \
            patch.object(codex_auth, 'refresh_codex_oauth_pure', native_refresh):
        run_agent = import_module('run_agent')
        agent = run_agent.AIAgent(provider=provider, model='gpt-6.1-sol', api_mode='codex_responses',
            api_key=access, base_url='pshermes-siwc://openai:managed' if product else target, max_iterations=3, enabled_toolsets=['siwc-fixture'],
            quiet_mode=True, skip_context_files=True, skip_memory=True, skip_background_review=True,
            reasoning_config={'enabled': True, 'effort': 'high'}, session_id='fixture-siwc-session', cwd=str(fixture.root))
        try:
            first = agent.run_conversation('first synthetic input', system_message='Offline SIWC contract.')
            result = agent.run_conversation('second synthetic input', system_message='Offline SIWC contract.',
                                            conversation_history=first['messages'])
            return {'requests': records, 'nativeRequests': native_requests, **({'leases': leases} if product else {}),
                    'nativeRefreshCalls': native_refresh_calls, 'toolCalls': tool_calls,
                    'completed': result.get('completed', False), 'finalResponse': result.get('final_response')}
        finally:
            agent.close()
            assert fixture.forbidden() == 0


if run_loop:
    with observe_provider():
        print(json.dumps(native_loop()))
    sys.exit(0)


transport = httpx.Client(transport=httpx.MockTransport(capture))
agent = SimpleNamespace(provider=provider, model='gpt-6.1-sol', api_mode='codex_responses',
                        _build_keepalive_http_client=lambda *_a, **_kw: transport,
                        _client_log_context=lambda: 'offline SIWC')
native = transport_module.ResponsesApiTransport()
kwargs = native.build_kwargs('gpt-6.1-sol', [
    {'role': 'user', 'content': 'first synthetic input'},
    {'role': 'assistant', 'content': 'first synthetic reply'},
    {'role': 'user', 'content': 'second synthetic input'},
], tools=[{'type': 'function', 'function': {'name': 'fixture_tick', 'description': 'A local synthetic tool.',
                                        'parameters': {'type': 'object', 'properties': {}}}}],
    instructions='Offline SIWC contract.', reasoning_config={'enabled': True, 'effort': 'high'},
    provider=provider, base_url=target, max_tokens=256, session_id='siwc-fixture')
original = json.dumps(kwargs, sort_keys=True)

with observe_provider(), patch.object(helpers, '_ra', lambda: SimpleNamespace(logger=logging.getLogger('offline'))), \
        patch.object(auth, 'refresh_codex_oauth_pure', native_refresh), \
        patch.object(codex_auth, 'refresh_codex_oauth_pure', native_refresh):
    client = helpers.create_openai_client(agent, {'api_key': access, 'base_url': target,
                                                'http_client': transport, 'max_retries': 0}, reason='offline', shared=False)
    try:
        try:
            with client.responses.stream(**kwargs) as stream:
                for _event in stream:
                    pass
        except openai.BadRequestError:
            pass  # The final HTTP boundary is deliberately rejected, not a successful inference.
        assert fixture.forbidden() == 0
        assert json.dumps(kwargs, sort_keys=True) == original, 'client adapter must not mutate native kwargs'
        adapter_used = type(client.responses).__name__ == 'PlanResponses'
        assert adapter_used == use_adapter, 'native client construction must use exactly the selected provider'
        print(json.dumps({'requests': records, 'nativeRequests': native_requests, 'nativeRefreshCalls': native_refresh_calls,
                          'clientAdapterUsed': adapter_used, 'originalKwargsUnchanged': True}))
    finally:
        client.close()
        transport.close()
