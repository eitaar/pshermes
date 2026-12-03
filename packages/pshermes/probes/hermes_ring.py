"""Installed Hermes probe. Keep only numeric observations and correlation IDs in memory."""
from importlib import import_module
from types import SimpleNamespace


class RingProbe:
    def __init__(self, home):
        self.db = import_module('hermes_state').SessionDB(home / 'ring.sqlite')
        plugins = import_module('hermes_cli.plugins')
        ctx = plugins.PluginContext(plugins.PluginManifest(name='fixture-meter'), plugins.get_plugin_manager())
        self.usage = {}
        self.finals = {}
        self.tools = []
        ctx.register_hook('post_api_request', self.sample)
        ctx.register_hook('post_llm_call', self.finish)

    def sample(self, *, session_id, turn_id, api_request_id, assistant_message, usage, context_length, **_):
        calls = tuple(call.id for call in assistant_message.tool_calls or [])
        self.usage[session_id, turn_id, api_request_id] = (calls, usage['prompt_tokens'], context_length)

    def tool_start(self, tool_id, *_):
        self.tools.append(tool_id)

    def finish(self, *, session_id, turn_id, conversation_history, **_):
        row = conversation_history[-1]
        if row['role'] == 'assistant' and not row.get('tool_calls') and row.get('_row_id'):
            self.finals[session_id, row['_row_id']] = turn_id

    def check(self, agent, first, final):
        receipt = import_module('tui_gateway.prompt_turn')._persisted_turn_receipt(SimpleNamespace(
            result=final, agent=agent, history=first['messages'],
            compression_count=getattr(agent.context_compressor, 'compression_count', None)),
            final['final_response'], 'complete')
        assert receipt and receipt.get('final_assistant_row_id'), 'no terminal receipt row ID'
        key = (agent.session_id, receipt['final_assistant_row_id'])
        assert key in self.finals, f'terminal row identity not shared (terminal hooks: {len(self.finals)})'
        assert self.tools == ['call_fixture'], 'missing observed tool-start identity'
        # Dictionary keys, not ordering, bind the two calls to the selected persisted turn.
        samples = [v for (sid, tid, rid), v in reversed(list(self.usage.items()))
                   if (sid, tid) == (key[0], self.finals[key]) and rid]
        assert sorted(samples) == [((), 12000, 100000), (tuple(self.tools), 8000, 100000)], samples
        assert ('foreign-session', key[1]) not in self.finals
        print('Hermes ring: matched persisted turn + tool IDs; latest input 12000, summed input 20000, window 100000')
