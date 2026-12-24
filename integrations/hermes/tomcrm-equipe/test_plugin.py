"""Tests for the tomcrm-equipe Hermes plugin: python3 -m unittest discover -s integrations/hermes/tomcrm-equipe"""
import importlib.util
import json
import os
import unittest
from unittest import mock

_HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("tomcrm_equipe", os.path.join(_HERE, "__init__.py"))
plugin = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(plugin)


class MessageFlowTest(unittest.TestCase):
    def setUp(self):
        plugin._TURNS.clear()
        plugin._PROPOSALS.clear()
        self.sent = []
        patcher = mock.patch.object(plugin, "_call", side_effect=lambda name, args: (self.sent.append((name, args)) or (True, "Mensagem enviada.")))
        patcher.start()
        self.addCleanup(patcher.stop)

    def propose(self):
        plugin._mark_turn(session_id="s", turn_id="t1")
        out = json.loads(plugin._message({"acao": "propor", "conversa": "c.ref", "texto": "Oi, temos vaga dia 16 às 17h.", "paciente": "Cris"}, "s"))
        return out["codigo"]

    def test_refuses_to_send_in_the_same_turn(self):
        code = self.propose()
        self.assertIn("espere a pessoa confirmar", plugin._message({"acao": "enviar", "codigo": code}, "s"))
        self.assertEqual(self.sent, [])

    def test_sends_once_after_confirmation(self):
        code = self.propose()
        plugin._mark_turn(session_id="s", turn_id="t2")
        self.assertEqual(plugin._message({"acao": "enviar", "codigo": code}, "s"), "Mensagem enviada.")
        self.assertEqual(self.sent, [("equipe_enviar_pelo_atendimento", {"conversa": "c.ref", "texto": "Oi, temos vaga dia 16 às 17h.", "retomar_ia": True})])
        self.assertIn("inválido", plugin._message({"acao": "enviar", "codigo": code}, "s"))
        self.assertEqual(len(self.sent), 1)

    def test_code_belongs_to_its_session(self):
        code = self.propose()
        plugin._mark_turn(session_id="other", turn_id="x")
        self.assertIn("inválido", plugin._message({"acao": "enviar", "codigo": code}, "other"))
        self.assertEqual(self.sent, [])

    def test_cancel_discards(self):
        code = self.propose()
        plugin._message({"acao": "cancelar", "codigo": code}, "s")
        plugin._mark_turn(session_id="s", turn_id="t2")
        self.assertIn("inválido", plugin._message({"acao": "enviar", "codigo": code}, "s"))


class BlockedDaysTest(unittest.TestCase):
    def test_drops_blocked_days(self):
        import datetime as dt
        text = "Horários livres:\n- quarta 2026-12-23: 13:00\n- segunda 2027-01-18: 14:00"
        out = plugin._without_blocked(text, [(dt.date(2026, 12, 23), dt.date(2027, 1, 15))])
        self.assertNotIn("2026-12-23", out.split("\n\n")[0])
        self.assertIn("2027-01-18", out)
        self.assertIn("Sem agenda em: 23/12/2026 a 15/01/2027", out)


if __name__ == "__main__":
    unittest.main()
