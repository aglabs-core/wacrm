"""Tom CRM tools for a company's team assistant (AG LABS).

The assistant talks to the company's own people (e.g. Bia assistente with the
nutri Gabi on Telegram), never to customers. Thin client of the CRM's MCP
endpoint (/api/aglabs/mcp) with a key of scope aglabs:team; the CRM decides
what it may see. Configured by the profile's .env: TOMCRM_MCP_URL and
TOMCRM_TEAM_KEY. Optional TOMCRM_BLOCKS_FILE points at the attendant's
agenda-bloqueios.json, so the free times shown here match what the attendant
may offer.

Sending to a patient is two steps, enforced here: 'propor' stores the exact
text and recipient and returns a code; 'enviar' accepts that code only in a
later turn (the person answered), once, within 30 minutes. One patient per
message: never a broadcast.
"""
import asyncio
import datetime as _dt
import http.client
import json
import logging
import os
import re
import secrets
import socket
import threading
import time
import urllib.error
import urllib.request

TOOLSET = "tomcrm_equipe"
_TIMEOUT = 25
_ATTEMPTS = 3
_BACKOFF = (1.0, 2.0)
_READS = {"equipe_agenda", "equipe_horarios_livres", "equipe_pacientes", "equipe_conversa"}
_SEND = "equipe_enviar_pelo_atendimento"
_PROPOSAL_TTL = 30 * 60
_MAX_TEXT = 1000

_HOME = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
_log = logging.getLogger("tomcrm_equipe")

UNAVAILABLE = "O Tom CRM não respondeu, mesmo tentando de novo. Avise que não consegui consultar agora e tente mais tarde."

_DAY_LINE = re.compile(r"^\s*- \S+ (\d{4}-\d{2}-\d{2}):")

# Turn bookkeeping: the last turn (person's message) seen in each session.
_TURNS = {}
_PROPOSALS = {}
_LOCK = threading.Lock()


def _env(name):
    """The profile's own .env wins: the key belongs to this profile only."""
    try:
        with open(os.path.join(_HOME, ".env"), encoding="utf-8") as fh:
            for line in fh:
                if line.startswith(name + "="):
                    return line.split("=", 1)[1].strip()
    except OSError:
        pass
    return os.environ.get(name, "").strip()


class _NotSent(Exception):
    """The request never reached the CRM (DNS or connection failure)."""


class _Transient(Exception):
    """The CRM may have received the request (timeout, 5xx, 429)."""


def _post(url, key, body):
    req = urllib.request.Request(url, data=body, method="POST", headers={
        "Content-Type": "application/json", "Accept": "application/json", "Authorization": "Bearer " + key,
        "User-Agent": "tomcrm-equipe/1.0 (AG LABS Hermes plugin)"})
    try:
        with urllib.request.urlopen(req, timeout=_TIMEOUT) as resp:
            return json.loads(resp.read().decode())
    except urllib.error.HTTPError as exc:
        if exc.code >= 500 or exc.code == 429:
            raise _Transient("HTTP %d" % exc.code) from exc
        raise
    except urllib.error.URLError as exc:
        reason = exc.reason
        if isinstance(reason, (socket.gaierror, ConnectionRefusedError)):
            raise _NotSent(type(reason).__name__) from exc
        raise _Transient(type(reason).__name__) from exc
    except (TimeoutError, socket.timeout) as exc:
        raise _Transient("timeout") from exc
    except (ConnectionError, http.client.HTTPException) as exc:
        raise _Transient(type(exc).__name__) from exc


def _call(name, args):
    """One CRM tool call -> (ok, text). Reads retry; the send only when it never left."""
    url, key = _env("TOMCRM_MCP_URL"), _env("TOMCRM_TEAM_KEY")
    if not url or not key:
        return False, "Tom CRM não configurado para a assistente (falta TOMCRM_MCP_URL ou TOMCRM_TEAM_KEY). Avise a AG LABS."
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                       "params": {"name": name, "arguments": args or {}}}).encode()
    data = None
    for attempt in range(_ATTEMPTS):
        try:
            data = _post(url, key, body)
            break
        except (_NotSent, _Transient) as exc:
            retry = isinstance(exc, _NotSent) or name in _READS
            last = attempt == _ATTEMPTS - 1
            _log.warning("tomcrm_equipe %s attempt %d/%d failed: %s", name, attempt + 1, _ATTEMPTS, exc)
            if not retry or last:
                if name == _SEND and isinstance(exc, _Transient):
                    return False, ("Não consegui confirmar o envio. Confira a conversa no Tom CRM antes de tentar "
                                   "de novo, para o paciente não receber duas vezes.")
                return False, UNAVAILABLE
            time.sleep(_BACKOFF[min(attempt, len(_BACKOFF) - 1)])
        except Exception as exc:  # noqa: BLE001 - the assistant gets a plain message, never a trace
            _log.warning("tomcrm_equipe %s failed: %s", name, type(exc).__name__)
            return False, UNAVAILABLE
    if "error" in data:
        return False, "Erro no Tom CRM: " + str(data["error"].get("message", ""))
    result = data.get("result", {})
    text = "\n".join(c.get("text", "") for c in result.get("content", []) if c.get("type") == "text")
    return (False, "ERRO: " + text) if result.get("isError") else (True, text)


# ---------------------------------------------------------------- dates without agenda

def _date(value):
    try:
        return _dt.date.fromisoformat(str(value).strip())
    except (TypeError, ValueError):
        return None


def _blocks():
    path = _env("TOMCRM_BLOCKS_FILE")
    if not path:
        return []
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
    except FileNotFoundError:
        return []
    except Exception as exc:  # noqa: BLE001 - never block the agenda because of this file
        _log.warning("tomcrm_equipe: unreadable %s (%s)", path, type(exc).__name__)
        return []
    items = data.get("bloqueios", []) if isinstance(data, dict) else data
    out = []
    for it in items if isinstance(items, list) else []:
        if isinstance(it, str):
            it = {"inicio": it}
        if not isinstance(it, dict):
            continue
        start, end = _date(it.get("inicio")), _date(it.get("fim") or it.get("inicio"))
        if start and end and end >= start:
            out.append((start, end))
    return sorted(out)


def _without_blocked(text, blocks):
    if not blocks:
        return text
    kept, hit = [], set()
    for line in text.splitlines():
        m = _DAY_LINE.match(line)
        day = _date(m.group(1)) if m else None
        block = next(((s, e) for s, e in blocks if day and s <= day <= e), None)
        if block:
            hit.add(block)
            continue
        kept.append(line)
    if not hit:
        return text
    fmt = lambda d: d.strftime("%d/%m/%Y")  # noqa: E731
    days = "; ".join(fmt(s) if s == e else "%s a %s" % (fmt(s), fmt(e)) for s, e in sorted(hit))
    return "\n".join(kept) + "\n\n(Sem agenda em: %s. Esses dias não podem ser oferecidos.)" % days


# ---------------------------------------------------------------- tools

_MESSAGE_SCHEMA = {
    "name": "equipe_mensagem_paciente",
    "description": (
        "Envia UMA mensagem a UM paciente pelo WhatsApp, em nome da Bia do atendimento, que continua a conversa "
        "quando o paciente responder (por exemplo, marca o horário oferecido). Fluxo obrigatório: 'propor' com a "
        "referência da conversa (de equipe_pacientes) e o texto exato -> mostrar à pessoa o destinatário e o texto "
        "e perguntar se pode enviar -> 'enviar' com o código, só depois que ela confirmar numa nova mensagem. "
        "'cancelar' descarta a proposta."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "acao": {"type": "string", "enum": ["propor", "enviar", "cancelar"]},
            "conversa": {"type": "string", "description": "propor: referência da conversa devolvida por equipe_pacientes."},
            "paciente": {"type": "string", "description": "propor: nome do paciente, para mostrar na confirmação."},
            "texto": {"type": "string", "description": "propor: o texto exato que o paciente vai ler (até 1000 caracteres)."},
            "retomar_ia": {"type": "boolean", "description": "propor: devolver a conversa para a Bia do atendimento continuar (padrão: sim)."},
            "codigo": {"type": "string", "description": "enviar/cancelar: código devolvido por 'propor'."},
        },
        "required": ["acao"],
        "additionalProperties": False,
    },
}


def _mark_turn(session_id=None, turn_id=None, **_kwargs):
    try:
        if session_id and turn_id:
            with _LOCK:
                _TURNS[str(session_id)] = str(turn_id)
                if len(_TURNS) > 500:
                    for k in list(_TURNS)[:250]:
                        _TURNS.pop(k, None)
    except Exception:  # noqa: BLE001 - never disturb the conversation
        pass
    return None


def _message(args, session):
    action = (args or {}).get("acao")
    now = time.time()
    with _LOCK:
        turn = _TURNS.get(session, "")
        for code in [c for c, p in _PROPOSALS.items() if now - p["at"] > _PROPOSAL_TTL]:
            _PROPOSALS.pop(code, None)
    if action == "propor":
        ref = str(args.get("conversa") or "").strip()
        text = str(args.get("texto") or "").strip()
        if not ref:
            return "Falta a referência da conversa: procure o paciente com equipe_pacientes."
        if not text or len(text) > _MAX_TEXT:
            return "Escreva o texto da mensagem (até %d caracteres)." % _MAX_TEXT
        code = secrets.token_hex(3)
        with _LOCK:
            _PROPOSALS[code] = {"session": session, "turn": turn, "at": now,
                                "args": {"conversa": ref, "texto": text, "retomar_ia": args.get("retomar_ia") is not False}}
        who = str(args.get("paciente") or "o paciente").strip()
        resume = ("Depois do envio, a Bia do atendimento continua a conversa quando %s responder." % who
                  if args.get("retomar_ia") is not False else "A conversa continua com a equipe depois do envio.")
        return json.dumps({"ok": True, "codigo": code, "para": who, "texto": text,
                           "proximo_passo": "Mostre o destinatário e o texto exatamente como estão e pergunte se pode "
                                            "enviar. Só chame 'enviar' depois que a pessoa confirmar numa nova mensagem.",
                           "observacao": resume}, ensure_ascii=False)
    code = str((args or {}).get("codigo") or "").strip()
    with _LOCK:
        proposal = _PROPOSALS.get(code)
        if action == "cancelar":
            _PROPOSALS.pop(code, None)
            return "Proposta descartada. Nada foi enviado."
        if action != "enviar":
            return "Ação inválida. Use propor, enviar ou cancelar."
        if not proposal or proposal["session"] != session:
            return "Código inválido ou expirado. Proponha a mensagem de novo."
        if not turn or proposal["turn"] == turn:
            return ("Ainda não enviei: mostre o texto e espere a pessoa confirmar numa nova mensagem. "
                    "Depois chame 'enviar' com o mesmo código.")
        _PROPOSALS.pop(code, None)  # single use, even if the send fails
    ok, text = _call(_SEND, proposal["args"])
    _log.info("tomcrm_equipe: message to a patient %s", "sent" if ok else "not confirmed")
    return text


def _schemas():
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "tools.json"), encoding="utf-8") as fh:
        return json.load(fh)


def _reader(name):
    def call(args):
        ok, text = _call(name, args)
        if ok and name == "equipe_horarios_livres":
            return _without_blocked(text, _blocks())
        return text

    async def handler(args, **_kwargs):
        return await asyncio.to_thread(call, args)
    return handler


async def _message_handler(args, session_id=None, **_kwargs):
    return await asyncio.to_thread(_message, args or {}, str(session_id or ""))


PROMPT = """## Tom CRM: Agenda, pacientes e mensagens
Você consulta o Tom CRM da clínica: a Agenda (equipe_agenda, equipe_horarios_livres) e as conversas dos pacientes no WhatsApp (equipe_pacientes, equipe_conversa). Quem conversa com os pacientes é a Bia do atendimento; você ajuda a equipe por aqui.
Quando pedirem para oferecer um horário ou avisar um paciente:
1. Ache o paciente com equipe_pacientes (nome ou telefone). Se vier mais de um, pergunte qual antes de seguir.
2. Leia a conversa com equipe_conversa para entender o pedido e a preferência dele.
3. Ache a vaga com equipe_horarios_livres a partir da data certa, avançando as semanas até encontrar uma que combine com a preferência. Ofereça só horários que a ferramenta mostrou.
4. Escreva a mensagem como a Bia do atendimento escreveria: curta, acolhedora, falando da nutri Gabi, com uma a três opções de horário e pedindo para o paciente confirmar. Não diga que já está marcado.
5. Chame equipe_mensagem_paciente com 'propor', mostre o destinatário e o texto exato e pergunte se pode enviar. Só chame 'enviar' depois de um sim numa nova mensagem.
6. Depois do envio, a Bia do atendimento continua quando o paciente responder e marca na Agenda. Avise que a vaga não fica reservada até lá.
Uma mensagem por paciente, nunca em massa. Você não marca, remarca nem desmarca: isso é com a Bia do atendimento ou com a equipe no Tom CRM. Se uma ferramenta falhar, diga o que não conseguiu, sem inventar dados."""


def register(ctx):
    for tool in _schemas():
        name = tool["name"]
        ctx.register_tool(
            name=name, toolset=TOOLSET, is_async=True,
            schema={"name": name, "description": tool.get("description", ""), "parameters": tool["inputSchema"]},
            handler=_reader(name), description=tool.get("description", ""),
        )
    ctx.register_tool(
        name=_MESSAGE_SCHEMA["name"], toolset=TOOLSET, schema=_MESSAGE_SCHEMA, handler=_message_handler,
        is_async=True, description=_MESSAGE_SCHEMA["description"], emoji="💬",
    )
    ctx.register_hook("pre_llm_call", _mark_turn)
    ctx.register_system_prompt_section("tomcrm-equipe", PROMPT, max_chars=2500)
