"""Fixture-only external Provider: adapt native Responses kwargs before the SDK."""

from openai import OpenAI
from providers import register_provider
from providers.base import ProviderProfile


class PlanStream:
    def __init__(self, stream):
        self.stream = stream

    def __iter__(self):
        terminal = False
        for event in self.stream:
            if event.type in ('response.completed', 'response.failed', 'response.incomplete'):
                terminal = True
            yield event
        if not terminal:
            raise RuntimeError('SIWC stream ended before a terminal response')

    def __getattr__(self, name):
        return getattr(self.stream, name)

    def __enter__(self):
        self.stream.__enter__()
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        return self.stream.__exit__(exc_type, exc_value, traceback)


class PlanResponses:
    def __init__(self, responses):
        self.responses = responses

    @staticmethod
    def kwargs(original):
        request = dict(original)
        extra = dict(request.pop('extra_body', None) or {})
        bypassed = 'input' in extra
        for field in ('input', 'tools', 'previous_response_id'):
            if field in extra:
                request[field] = extra.pop(field)
        for field in ('max_output_tokens', 'temperature', 'prompt_cache_retention'):
            request.pop(field, None)
            extra.pop(field, None)
        if request.get('previous_response_id') or not isinstance(request.get('input'), list):
            raise ValueError('SIWC requires full input, not server-side continuation')
        tools = request.pop('tools', [])
        if any(tool.get('type') not in ('function', 'custom') for tool in tools):
            raise ValueError('unsupported SIWC tool declaration')
        request['input'] = ([{'type': 'additional_tools', 'role': 'developer', 'tools': tools}] if tools else []) + list(request['input'])
        # Keep Hermes' bulk-payload SDK-transform bypass for long histories.
        if bypassed:
            extra['input'] = request.pop('input')
        if extra:
            request['extra_body'] = extra
        return request

    def create(self, **kwargs):
        response = self.responses.create(**self.kwargs(kwargs))
        return PlanStream(response) if kwargs.get('stream') else response

    def stream(self, **kwargs):
        return self.responses.stream(**self.kwargs(kwargs))

    def __getattr__(self, name):
        return getattr(self.responses, name)


class PlanProfile(ProviderProfile):
    def create_client(self, **kwargs):
        if str(kwargs.get('base_url', '')).rstrip('/') != 'https://api.openai.com/v1':
            raise ValueError('unexpected SIWC endpoint')
        client = OpenAI(**kwargs)
        client.responses = PlanResponses(client.responses)
        return client


register_provider(PlanProfile(name='pshermes-siwc-fixture', base_url='https://api.openai.com/v1',
                              api_mode='codex_responses', supports_health_check=False))
