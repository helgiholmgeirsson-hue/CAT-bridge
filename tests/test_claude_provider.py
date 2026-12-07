import json
import sys
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
import server


def claude_reply(*content, stop='end_turn'):
    return BytesIO(json.dumps({'type': 'message', 'role': 'assistant', 'stop_reason': stop, 'content': content}).encode())


def text_block(value):
    return {'type': 'text', 'text': value if isinstance(value, str) else json.dumps(value)}


class ClaudeProviderTests(unittest.TestCase):
    def claude(self, key='sk-ant-fixture-only'):
        return patch.multiple(server, PROVIDER='anthropic', MODEL=server.CLAUDE_MODEL, KEY=key)

    def test_request_uses_opus_effort_and_no_unsupported_parameters(self):
        with self.claude(), patch.object(server.ANTHROPIC_HTTP, 'open', return_value=claude_reply(
                {'type': 'thinking', 'thinking': '', 'signature': 'x'}, text_block({'ok': True}))) as provider:
            result = server.model_json([
                {'role': 'system', 'content': 'Brief.'}, {'role': 'user', 'content': 'Question'},
            ])
        self.assertEqual(result, {'ok': True})
        request = provider.call_args.args[0]
        body = json.loads(request.data)
        self.assertEqual(request.full_url, 'https://api.anthropic.com/v1/messages')
        self.assertEqual(request.get_header('Authorization'), 'Bearer sk-ant-fixture-only')
        self.assertEqual(request.get_header('Anthropic-version'), '2026-10-21')
        self.assertEqual(body['model'], 'claude-opus-5-5')
        self.assertEqual(body['output_config'], {'effort': server.CLAUDE_EFFORT})
        self.assertGreaterEqual(body['max_tokens'], 32000)
        self.assertTrue(body['system'].startswith('Brief.'))
        self.assertEqual(body['messages'], [{'role': 'user', 'content': 'Question'}])
        for unsupported in ('thinking', 'temperature', 'top_p', 'tool_choice', 'store'):
            self.assertNotIn(unsupported, body)
        self.assertGreaterEqual(provider.call_args.kwargs['timeout'], 600)

    def test_fenced_json_and_editor_tool_calls(self):
        tools = list(server.EDITOR_TOOLS.values())
        with self.claude(), patch.object(server.ANTHROPIC_HTTP, 'open', side_effect=[
                claude_reply(text_block('```json\n{"answer": "ok", "proposals": []}\n```')),
                claude_reply({'type': 'tool_use', 'id': 't1', 'name': 'run_phrase_qa', 'input': {}}, stop='tool_use'),
        ]) as provider:
            self.assertEqual(server.model_json([{'role': 'user', 'content': 'x'}]), {'answer': 'ok', 'proposals': []})
            call = server.model_json([{'role': 'user', 'content': 'x'}], tools=tools)
        self.assertEqual(call, server.EditorCall('run_phrase_qa', {}))
        sent = json.loads(provider.call_args.args[0].data)['tools']
        self.assertEqual({tool['name'] for tool in sent}, set(server.EDITOR_TOOLS))
        self.assertTrue(all(tool['strict'] is True and tool['input_schema']['additionalProperties'] is False for tool in sent))

    def test_key_errors_refusals_and_truncation_are_reported(self):
        failure = HTTPError('https://api.anthropic.com/v1/messages', 401, 'fixture', None, None)
        with self.claude(), patch.object(server.ANTHROPIC_HTTP, 'open', side_effect=failure):
            with self.assertRaises(server.ProviderError) as caught:
                server.model_json([{'role': 'user', 'content': 'x'}])
        self.assertEqual(caught.exception.code, 'api_key_invalid')
        for stop, code in (('refusal', 'api_refusal'), ('max_tokens', 'api_response_invalid')):
            with self.claude(), patch.object(server.ANTHROPIC_HTTP, 'open', return_value=claude_reply(text_block('{}'), stop=stop)):
                with self.assertRaises(server.ProviderError) as caught:
                    server.model_json([{'role': 'user', 'content': 'x'}])
            self.assertEqual(caught.exception.code, code)

    def test_anthropic_key_switches_provider_after_a_low_effort_test(self):
        with patch.multiple(server, PROVIDER='openai', MODEL=server.OPENAI_MODEL, KEY=''), \
                patch.object(server.ANTHROPIC_HTTP, 'open', return_value=claude_reply(text_block({'ok': True}))) as provider:
            result = server.configure_ai({'apiKey': 'sk-ant-api03-fixture'})
            self.assertEqual((server.PROVIDER, server.MODEL, server.KEY), ('anthropic', 'claude-opus-5-5', 'sk-ant-api03-fixture'))
        self.assertEqual(result, {'ok': True, 'model': 'claude-opus-5-5', 'apiConfigured': True})
        self.assertEqual(json.loads(provider.call_args.args[0].data)['output_config'], {'effort': 'low'})

    def test_failed_anthropic_key_keeps_the_current_provider(self):
        failure = HTTPError('https://api.anthropic.com/v1/messages', 401, 'fixture', None, None)
        with patch.multiple(server, PROVIDER='openai', MODEL=server.OPENAI_MODEL, KEY='sk-current'), \
                patch.object(server.ANTHROPIC_HTTP, 'open', side_effect=failure):
            with self.assertRaises(server.ProviderError):
                server.configure_ai({'apiKey': 'sk-ant-api03-wrong'})
            self.assertEqual((server.PROVIDER, server.KEY), ('openai', 'sk-current'))

    def test_review_through_claude_keeps_the_existing_safeguards(self):
        rows = [{'id': '1', 'source': 'Save', 'target': 'Gem', 'locked': False, 'confirmed': False, 'tagged': False},
                {'id': '2', 'source': 'Close', 'target': 'Luk', 'locked': True, 'confirmed': False, 'tagged': False}]
        answer = {'answer': 'Two proposals.', 'proposals': [
            {'id': '1', 'target': 'Gem nu', 'reason': 'Clearer call to action.'},
            {'id': '2', 'target': 'Luk nu', 'reason': 'Locked row must be ignored.'}]}
        data = server.valid_request({'message': 'Post-edit', 'mode': 'api', 'authorized': True, 'workflow': 'MTPE', 'segments': rows})
        with self.claude(), patch.object(server.ANTHROPIC_HTTP, 'open', return_value=claude_reply(text_block(answer))):
            result = server.ai(data)
        self.assertEqual([p['id'] for p in result['proposals']], ['1'])
        self.assertEqual(result['mode'], 'api')

    def test_public_lookup_uses_claude_web_search_citations(self):
        lookup = claude_reply(
            {'type': 'server_tool_use', 'id': 's1', 'name': 'web_search', 'input': {'query': 'Parish Smith'}},
            {'type': 'text', 'text': 'Official site.', 'citations': [
                {'type': 'web_search_result_location', 'url': 'https://example.com/parish', 'title': 'Parish',
                 'cited_text': 'Parish Smith', 'encrypted_index': 'x'}]})
        rows = [{'id': '3', 'source': 'Featuring Parish Smith', 'target': 'Med Parrish Smith', 'locked': False, 'confirmed': False, 'tagged': False}]
        with self.claude(), patch.object(server.ANTHROPIC_HTTP, 'open', return_value=lookup) as provider, \
                patch.object(server, 'discover_links', return_value={'sources': []}) as pages:
            server.research_public([{'id': '3', 'term': 'Parish Smith'}], rows)
        body = json.loads(provider.call_args.args[0].data)
        self.assertEqual(body['tools'][0]['type'], 'web_search_20250305')
        self.assertEqual(pages.call_args.args[0]['links'], ['https://example.com/parish'])


if __name__ == '__main__':
    unittest.main()
