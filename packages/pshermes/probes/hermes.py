"""Exercise a single installed Hermes AIAgent, with only the fixture tool and loopback transport."""
import json
import os
import platform
import socket
import sys
from importlib import import_module
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import urlparse

home = Path(os.environ['HERMES_HOME']).resolve()
base = os.environ['PROBE_URL']
port = urlparse(base).port
key = os.environ['PROBE_LOCAL']
platform.uname()
pair = getattr(getattr(socket, '_fallback_socketpair', None), '__code__', None)


def guard(event, args):
    if event == 'socket.connect':
        if pair and sys._getframe(1).f_code is pair:
            return
        if args[1] != ('127.0.0.1', port):
            raise RuntimeError('Non-provider fixture connection refused')
    if event == 'socket.getaddrinfo' and (args[0] != '127.0.0.1' or int(args[1]) != port):
        raise RuntimeError('External fixture DNS refused')
    if event in ('subprocess.Popen', 'os.system', 'socket.sendto'):
        raise RuntimeError('External fixture I/O refused')
    if event == 'open' and isinstance(args[0], (str, bytes)):
        path = Path(os.fsdecode(args[0]))
        writing = args[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND)
        if (writing or path.name in ('config.yaml', 'settings.json', '.env', 'auth.json', 'oauth.json', 'provider.yml', '.pshermes-provider-host.json')) and str(path).casefold() != os.devnull.casefold() and not path.resolve().is_relative_to(home):
            raise RuntimeError('Non-fixture file access refused')


sys.addaudithook(guard)
sys.path.insert(0, sys.argv[1])
# Only import the explicitly selected installation after installing the I/O guard.
httpx = import_module('httpx')
version_info = import_module('hermes_cli.version_info')
hermes_config = import_module('hermes_cli.config')
switch_model = import_module('hermes_cli.model_switch').switch_model
registry = import_module('tools.registry').registry

ring = sys.argv[2:] == ['ring']
config = home / 'config.yaml'
source = json.dumps({'model': {'default': 'fixture/a', 'provider': 'custom:pshermes', 'context_length': 65536},
    'providers': {'pshermes': {'base_url': base, 'api_key_env': 'PROBE_LOCAL', 'api_mode': 'codex_responses', 'discover_models': False,
        **({'models': {'fixture/b': {'context_length': 100000}}} if ring else {})}},
    **({'auxiliary': {'title_generation': {'enabled': False}}} if ring else {}),
    'tools': {'tool_search': {'enabled': 'off'}}, 'compression': {'enabled': False}, 'agent': {'environment_probe': False}})
config.write_text(source)
ticks = []


def tick(_args, **_kwargs):
    ticks.append(1)
    return json.dumps({'result': os.environ['PROBE_TICK']})


registry.register(name='fixture_tick', toolset='provider-fixture', schema={'name': 'fixture_tick', 'description': 'Offline fixture.',
    'parameters': {'type': 'object', 'properties': {}}}, handler=tick)


def listing():
    response = httpx.get(base + '/models', headers={'authorization': 'Bearer ' + key}, trust_env=False)
    response.raise_for_status()
    return [row['id'] for row in response.json()['data']]


with patch.object(version_info, 'get_version_info', lambda: SimpleNamespace(base_version='fixture', display_version='fixture', commit='fixture')):
    AIAgent = import_module('run_agent').AIAgent
    probe = None
    ring_options = {}
    if ring:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        probe = import_module('hermes_ring').RingProbe(home)
        ring_options = {'session_db': probe.db, 'tool_start_callback': probe.tool_start}
    initial = listing()
    assert initial == ['fixture/a']
    agent = AIAgent(provider='custom:pshermes', model=initial[0], api_mode='codex_responses', base_url=base, api_key=key,
        enabled_toolsets=['provider-fixture'], max_iterations=3, quiet_mode=True, skip_context_files=True, skip_memory=True,
        skip_background_review=True, session_id='provider-loop-fixture', cwd=str(home), **ring_options)
    try:
        first = agent.run_conversation('first fixture input', system_message='Offline fixture.')
        assert first.get('completed') and first['final_response'] == 'first fixture reply', 'first turn did not complete'
        ids = listing()
        assert ids == ['fixture/a', 'fixture/b']
        cfg = hermes_config.load_config()
        result = switch_model(raw_input=ids[1], current_provider=agent.provider, current_model=agent.model, current_base_url=base,
            current_api_key=key, explicit_provider='custom:pshermes', user_providers=cfg['providers'], custom_providers=hermes_config.get_compatible_custom_providers(cfg))
        assert result.success and result.new_model == ids[1] and result.base_url.rstrip('/') == base and result.api_key == key
        agent.switch_model(result.new_model, result.target_provider, api_key=result.api_key, base_url=result.base_url, api_mode='codex_responses')
        final = agent.run_conversation('second fixture input', system_message='Offline fixture.', conversation_history=first['messages'])
        assert final.get('completed') and final['final_response'] == 'offline complete' and ticks == [1], 'tool continuation did not settle'
        if probe is not None:
            probe.check(agent, first, final)
        assert config.read_text() == source
    finally:
        agent.close()
        if probe is not None:
            probe.db.close()
