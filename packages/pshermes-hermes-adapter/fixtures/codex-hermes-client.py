"""Disposable native Hermes builder/OpenAI SDK contract, never live transport."""

import base64
import json
import logging
import os
import sys
from contextlib import suppress
from importlib import import_module
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

root = Path(os.environ['CODEX_CONTRACT_ROOT']).resolve()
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
