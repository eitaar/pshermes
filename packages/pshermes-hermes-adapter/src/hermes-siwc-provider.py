"""Managed Hermes SIWC provider. Native Hermes still owns inference and tools."""
import json
import os
import queue
import subprocess
import threading
from importlib import import_module
from pathlib import Path

httpx = import_module('httpx')
OpenAI = import_module('openai').OpenAI
APIStatusError = import_module('openai').APIStatusError
register_provider = import_module('providers').register_provider
ProviderProfile = import_module('providers.base').ProviderProfile

SENTINEL = 'pshermes-siwc://openai:managed'
ENDPOINT = 'https://api.openai.com/v1'


class NodeLease:
    def __init__(self):
        node = os.environ.get('PSHERMES_AUTH_NODE', '')
        helper = os.environ.get('PSHERMES_AUTH_HELPER', '')
        directory = os.environ.get('PSHERMES_MODEL_CONFIG_DIR', '')
        if not all(Path(value).is_absolute() for value in (node, helper, directory)):
            raise RuntimeError('Managed authentication configuration missing')
        self.child = subprocess.Popen([node, helper, directory], stdin=subprocess.PIPE,
                                      stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                      text=True, encoding='utf-8', creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        assert self.child.stdout is not None and self.child.stdin is not None
        self.reader, self.writer = self.child.stdout, self.child.stdin
        try:
            # Startup includes several fenced OS/store operations, each with its own deadline.
            receipt = self.read(timeout=90)
            if set(receipt) != {'requestId', 'accessToken', 'epoch', 'expiresAt', 'generation', 'registrationId'}:
                raise RuntimeError('Invalid authentication receipt')
            token = receipt['accessToken']
            if not isinstance(token, str) or not token or any(ord(c) <= 32 or ord(c) == 127 for c in token):
                raise RuntimeError('Invalid authentication receipt')
            self.access_token = token
            self.request_id = receipt['requestId']
        except BaseException:
            self.close()
            raise RuntimeError('Managed authentication refused') from None

    def read(self, timeout=30):
        result = queue.Queue(maxsize=1)
        def receive():
            try:
                result.put(self.reader.readline(65537))
            except BaseException:
                result.put('')
        threading.Thread(target=receive, daemon=True).start()
        line = result.get(timeout=timeout)
        if len(line) > 65536 or not line.endswith('\n'):
            raise RuntimeError('Authentication helper unavailable')
        try:
            return json.loads(line)
        except ValueError:
            raise RuntimeError('Authentication helper response invalid') from None

    def close(self):
        if self.child.poll() is None:
            self.child.kill()
        self.child.wait(timeout=5)
        self.writer.close()
        self.reader.close()

    def settle(self, operation):
        try:
            self.writer.write(json.dumps({'operation': operation, 'requestId': self.request_id}) + '\n')
            self.writer.flush()
            if self.read() != {'ok': True}:
                raise RuntimeError('Authentication settlement refused')
        finally:
            self.close()

    def finish(self):
        self.settle('finish')

    def uncertain(self):
        self.settle('uncertain')


open_lease = NodeLease


class PlanStream:
    def __init__(self, response, lease, owner):
        self.response, self.lease, self.owner = response, lease, owner
        self.settled = False

    def __iter__(self):
        try:
            for event in self.response:
                if event.type in ('response.completed', 'response.failed', 'response.incomplete'):
                    self.lease.finish()
                    self.settled = True
                    if event.type != 'response.completed':
                        raise RuntimeError('Managed ChatGPT request failed')
                yield event
            if not self.settled:
                raise RuntimeError('Managed ChatGPT response was interrupted')
        except BaseException:
            self.owner.failed = True
            raise RuntimeError('Managed ChatGPT request failed') from None
        finally:
            self.close()

    def close(self):
        try:
            if not self.settled:
                self.owner.failed = True
                self.lease.uncertain()
                self.settled = True
        finally:
            self.owner.active = None
            self.response.close()

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.close()


class PlanResponses:
    def __init__(self, responses):
        self.responses = responses
        self.active = None
        self.failed = False

    @staticmethod
    def kwargs(original):
        request = dict(original)
        extra = dict(request.pop('extra_body', None) or {})
        bypassed = 'input' in extra
        for field, value in extra.items():
            if field in request and request[field] != value:
                raise ValueError('Conflicting SIWC body override')
            request[field] = value
        for field in ('max_output_tokens', 'temperature', 'prompt_cache_retention'):
            request.pop(field, None)
        allowed = {'model', 'input', 'instructions', 'reasoning', 'text', 'tools', 'tool_choice',
                   'parallel_tool_calls', 'stream', 'store', 'include', 'service_tier', 'prompt_cache_key',
                   'extra_headers', 'timeout'}
        if set(request) - allowed:
            raise ValueError('Unsupported SIWC request field')
        if not isinstance(request.get('input'), list):
            raise ValueError('SIWC requires complete input')
        tools = request.pop('tools', [])
        if any(tool.get('type') not in ('function', 'custom') for tool in tools):
            raise ValueError('Unsupported SIWC tool declaration')
        request['input'] = ([{'type': 'additional_tools', 'role': 'developer', 'tools': tools}] if tools else []) + list(request['input'])
        if bypassed:
            request['extra_body'] = {'input': request.pop('input')}
        return request

    def authorize(self, request):
        if self.active is None or self.failed or request.method != 'POST' or str(request.url) != ENDPOINT + '/responses':
            raise RuntimeError('Managed ChatGPT route refused')
        for header in ('authorization', 'api-key', 'x-api-key', 'chatgpt-account-id'):
            request.headers.pop(header, None)
        request.headers['Authorization'] = 'Bearer ' + self.active.access_token

    def create(self, **kwargs):
        if self.failed or self.active is not None:
            raise RuntimeError('Managed ChatGPT client requires recovery')
        request = self.kwargs(kwargs)
        if request.get('stream') is not True or request.get('store') is not False:
            raise ValueError('Managed ChatGPT requires non-stored streaming')
        self.active = open_lease()
        try:
            return PlanStream(self.responses.create(**request), self.active, self)
        except BaseException as error:
            self.failed = True
            try:
                status = getattr(error, 'status_code', None)
                if isinstance(error, APIStatusError) and isinstance(status, int) and 400 <= status < 500:
                    self.active.finish()
                else:
                    self.active.uncertain()
            finally:
                self.active = None
            raise RuntimeError('Managed ChatGPT request failed') from None

    def stream(self, **kwargs):
        return self.create(**{**kwargs, 'stream': True})


class PlanProfile(ProviderProfile):
    def create_client(self, **kwargs):
        if str(kwargs.get('base_url', '')).rstrip('/') != SENTINEL:
            raise ValueError('Managed ChatGPT route refused')
        # An invalid-port sentinel makes native fallback fail at construction, before HTTP.
        client = OpenAI(**{**kwargs, 'api_key': 'managed-access-only', 'base_url': ENDPOINT,
                           'max_retries': 0, 'http_client': httpx.Client(trust_env=False, follow_redirects=False)})
        responses = PlanResponses(client.responses)
        client.responses = responses
        client._client.event_hooks['request'].append(responses.authorize)
        return client


# Gateway resolves named custom routes to "custom" before constructing AIAgent.
# Both registrations are confined to the dedicated managed Hermes home.
for provider_name in ('custom:openai', 'custom'):
    register_provider(PlanProfile(name=provider_name, base_url=SENTINEL,
                                  api_mode='codex_responses', supports_health_check=False))
