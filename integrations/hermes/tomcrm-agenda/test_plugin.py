"""Tests for the tomcrm-agenda Hermes plugin: python3 -m unittest discover integrations/hermes/tomcrm-agenda"""
import importlib.util
import json
import os
import socket
import threading
import unittest
import urllib.error
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock

_HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("tomcrm_agenda", os.path.join(_HERE, "__init__.py"))
plugin = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(plugin)


class _Handler(BaseHTTPRequestHandler):
    statuses = []
    calls = 0

    def do_POST(self):  # noqa: N802
        type(self).calls += 1
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        status = type(self).statuses.pop(0) if type(self).statuses else 200
        body = json.dumps({"jsonrpc": "2.0", "id": 1, "result": {"content": [{"type": "text", "text": "ok"}]}})
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *args):
        pass


class PluginTest(unittest.TestCase):
    def setUp(self):
        _Handler.statuses, _Handler.calls = [], 0
        self.server = HTTPServer(("127.0.0.1", 0), _Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        url = "http://127.0.0.1:%d/api/aglabs/mcp" % self.server.server_port
        env = {"TOMCRM_MCP_URL": url, "TOMCRM_MCP_KEY": "k"}
        self.patches = [mock.patch.object(plugin, "_env", lambda name: env.get(name, "")),
                        mock.patch.object(plugin.time, "sleep", lambda s: None)]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.server.shutdown()
        self.server.server_close()

    def run_tool(self, tool):
        import asyncio
        return asyncio.run(plugin._make_handler(tool)({"conversa": "c.x"}))

    def test_ok(self):
        self.assertEqual(self.run_tool("agenda_horarios_livres"), "ok")
        self.assertEqual(_Handler.calls, 1)

    def test_dns_failure_is_retried_for_every_tool(self):
        real = plugin._post
        failures = {"n": 0}

        def flaky(url, key, body):
            if failures["n"] < 2:
                failures["n"] += 1
                raise plugin._NotSent("gaierror")
            return real(url, key, body)

        with mock.patch.object(plugin, "_post", flaky):
            self.assertEqual(self.run_tool("agenda_marcar"), "ok")
        self.assertEqual(_Handler.calls, 1)

    def test_real_dns_error_is_classified_as_not_sent(self):
        err = urllib.error.URLError(socket.gaierror(-3, "Temporary failure in name resolution"))
        with mock.patch.object(plugin.urllib.request, "urlopen", side_effect=err):
            with self.assertRaises(plugin._NotSent):
                plugin._post("http://x", "k", b"{}")

    def test_5xx_retried_only_for_read_only_tools(self):
        _Handler.statuses = [502]
        self.assertEqual(self.run_tool("agenda_horarios_livres"), "ok")
        self.assertEqual(_Handler.calls, 2)

        _Handler.statuses, _Handler.calls = [502], 0
        self.assertEqual(self.run_tool("agenda_marcar"), plugin.UNAVAILABLE)
        self.assertEqual(_Handler.calls, 1)

    def test_gives_up_after_attempts(self):
        _Handler.statuses = [503, 503, 503, 503]
        self.assertEqual(self.run_tool("agenda_meus_agendamentos"), plugin.UNAVAILABLE)
        self.assertEqual(_Handler.calls, plugin._ATTEMPTS)

    def test_confirming_again_is_safe_so_it_retries(self):
        _Handler.statuses = [502]
        self.assertEqual(self.run_tool("agenda_confirmar"), "ok")
        self.assertEqual(_Handler.calls, 2)

    def test_dates_without_agenda_are_refused_before_the_crm(self):
        import asyncio
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "agenda-bloqueios.json")
            with open(path, "w", encoding="utf-8") as fh:
                json.dump({"bloqueios": [{"inicio": "2026-12-23", "fim": "2027-01-15"}]}, fh)
            with mock.patch.object(plugin, "_BLOCKS_FILE", path):
                book = plugin._make_handler("agenda_marcar")
                asyncio.run(book({"conversa": "c.x", "data": "2026-12-24", "hora": "10:00"}))
                self.assertEqual(_Handler.calls, 0)
                self.assertEqual(asyncio.run(book({"conversa": "c.x", "data": "2026-12-22", "hora": "10:00"})), "ok")


if __name__ == "__main__":
    unittest.main()
