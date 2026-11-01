"""Real installed Gateway on a private loopback socket; external HTTP is synthetic."""

import json
import socket
import threading
import traceback
from contextlib import ExitStack
from email.message import Message
from importlib import import_module
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import patch
from urllib.response import addinfourl

import requests

# These dependencies live in the explicitly selected native Hermes interpreter.
uvicorn = import_module('uvicorn')
fastapi = import_module('fastapi')
WebSocket = fastapi.WebSocket
Request = fastapi.Request

# Supplied by the audit-guarded codex-hermes-client.py runner, not product code.
fixture: SimpleNamespace = globals()['fixture']
root = fixture.root
httpx = fixture.httpx
model = 'gpt-6.1-sol'
target = 'https://chatgpt.com/backend-api/codex'
records = []
native_refreshes = 0
clients = []


def save_stats():
    (root / 'gateway-stats.json').write_text(json.dumps({
        'requests': records, 'nativeRefreshes': native_refreshes, 'forbidden': fixture.forbidden()}))


def capture(request):
    assert str(request.url) == target + '/responses'
    try:
        body = json.loads(request.content)
        access = json.loads((root / 'access.json').read_text())['access']
    except (OSError, ValueError, KeyError) as error:
        raise RuntimeError('invalid offline request or access snapshot') from error
    records.append({'thread': threading.current_thread().name,
                    'primary': any(frame.name == 'run_codex_stream' for frame in traceback.extract_stack(limit=22)),
                    'bearerMatches': request.headers.get('Authorization') == 'Bearer ' + access,
                    'accountMatches': request.headers.get('ChatGPT-Account-ID') == 'fixture-account',
                    'model': body.get('model'), 'reasoning': body.get('reasoning', {}).get('effort'),
                    'messages': [{'role': item['role'], 'text': item.get('content') if isinstance(item.get('content'), str)
                                  else ''.join(part.get('text', '') for part in item.get('content', []) if isinstance(part, dict))}
                                 for item in body.get('input', []) if item.get('role') in ('user', 'assistant')]})
    save_stats()
    text = ('offline gateway complete ' + str(sum(row['primary'] for row in records))
            if records[-1]['primary'] else 'offline auxiliary complete')
    item = {'type': 'message', 'id': f'msg_fixture_{len(records)}', 'role': 'assistant', 'status': 'completed',
            'content': [{'type': 'output_text', 'text': text, 'annotations': []}]}
    response = {'id': f'resp_fixture_{len(records)}', 'object': 'response', 'model': model, 'status': 'completed',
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


def offline_registry(_adapter, request, **_kwargs):
    assert request.method == 'GET' and request.url == 'https://models.dev/api.json'
    response = requests.Response()
    response.status_code = 200
    response._content = b'{}'
    return response


def offline_catalog(request, **_kwargs):
    assert request.get_method() == 'GET' and request.full_url == target + '/models'
    return addinfourl(BytesIO(json.dumps({'data': [{'id': model}]}).encode()), Message(), request.full_url, 200)


def native_refresh(*_args, **_kwargs):
    global native_refreshes
    native_refreshes += 1
    save_stats()
    raise RuntimeError('native refresh forbidden')


run_agent = import_module('run_agent')
auxiliary = import_module('agent.auxiliary_client')
catalog = import_module('hermes_cli.models')
auth = import_module('hermes_cli.auth')
codex_auth = import_module('hermes_cli.auth_codex')
server = import_module('tui_gateway.server')
ws_module = import_module('tui_gateway.ws')
session_routes = import_module('hermes_cli.web_routers.sessions')
app = fastapi.FastAPI()


@app.get('/api/sessions/{session_id}/export')
async def history_export(session_id: str, request: Request):
    if request.headers.get('X-Hermes-Session-Token') != 'fixture-gateway-access':
        raise fastapi.HTTPException(status_code=401)
    return await session_routes.export_session_endpoint(session_id, profile=None)


@app.websocket('/api/ws')
async def gateway(ws: WebSocket):
    if ws.query_params.get('token') != 'fixture-gateway-access':
        await ws.close(code=1008)
        return
    await ws_module.handle_ws(ws, subprotocol='hermes-gateway-v1')


sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
sock.bind(('127.0.0.1', 0))
sock.listen(16)
port = sock.getsockname()[1]
config = uvicorn.Config(app, host='127.0.0.1', port=port, log_level='warning', access_log=False, loop='asyncio')
with ExitStack() as stack:
    stack.enter_context(patch.object(httpx.HTTPTransport, 'handle_request', offline_metadata))
    stack.enter_context(patch.object(import_module('requests.adapters').HTTPAdapter, 'send', offline_registry))
    stack.enter_context(patch.object(catalog, '_urlopen_model_catalog_request', offline_catalog))
    stack.enter_context(patch.object(run_agent.AIAgent, '_build_keepalive_http_client', transport_only))
    stack.enter_context(patch.object(auxiliary, '_openai_http_client_kwargs', lambda *_a, **_kw: {'http_client': transport_only()}))
    stack.enter_context(patch.object(auth, 'refresh_codex_oauth_pure', native_refresh))
    stack.enter_context(patch.object(codex_auth, 'refresh_codex_oauth_pure', native_refresh))
    # Workspace VCS metadata is not the Gateway/auth contract and must not spawn git.
    stack.enter_context(patch.object(server.git_probe, 'run_git', lambda *_a, **_kw: ''))
    save_stats()
    (root / 'gateway-ready.json').write_text(json.dumps({'port': port}))
    uvicorn.Server(config).run(sockets=[sock])
