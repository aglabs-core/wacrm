"""Tom CRM Agenda tools for an AG LABS managed agent.

Thin client of the CRM's MCP endpoint (/api/aglabs/mcp): the tool list and
the rules (working hours, notice, the customer of the conversation) live in
the CRM. Configured by env: TOMCRM_MCP_URL and TOMCRM_MCP_KEY.

Network hiccups (a DNS lookup that times out, a refused connection) must not
turn into "the agenda is down" for the customer, so calls are retried:
- every tool retries when the request never left this machine (DNS or
  connection failure), which cannot duplicate a booking;
- tools that only read, or set the same status again (confirm, arrival), also
  retry on timeouts and on 5xx/429 answers.

Dates without agenda (1.2): when the profile has instrucoes/agenda-bloqueios.json
({"bloqueios": [{"inicio": "AAAA-MM-DD", "fim": "AAAA-MM-DD"}]}), those days
are removed from the free slots and booking/rescheduling on them is refused
before reaching the CRM. No file, no change. The file is read on every call,
so an edit applies at once; an unreadable file is ignored (logged), never
blocking the whole agenda.
"""
import asyncio
import datetime as _dt
import http.client
import json
import logging
import os
import re
import socket
import time
import urllib.error
import urllib.request

TOOLSET = "tomcrm_agenda"
_TIMEOUT = 20
_ATTEMPTS = 3
_BACKOFF = (1.0, 2.0)
# Safe to repeat after any failure: they only read, or set the same status/link again.
_REPEATABLE = {"agenda_horarios_livres", "agenda_meus_agendamentos", "agenda_localizar",
               "agenda_confirmar", "agenda_chegou"}

_PROFILE_HOME = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
_BLOCKS_FILE = os.path.join(_PROFILE_HOME, "instrucoes", "agenda-bloqueios.json")
_log = logging.getLogger("tomcrm_agenda")

UNAVAILABLE = (
    "A Agenda não respondeu, mesmo tentando de novo. Diga ao cliente que vai "
    "confirmar os horários com a equipe e passe a conversa para a equipe."
)

# One line per day in agenda_horarios_livres: "- segunda 2026-12-14: 08:00, 09:00".
_DAY_LINE = re.compile(r"^\s*- \S+ (\d{4}-\d{2}-\d{2}):")
_MAX_REQUERY = 2


def _env(name):
    """The profile's own .env wins: the key belongs to this profile only."""
    try:
        with open(os.path.join(_PROFILE_HOME, ".env"), encoding="utf-8") as fh:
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
        # Cloudflare (production CRM) blocks the default Python-urllib agent.
        "User-Agent": "tomcrm-agenda/1.4 (AG LABS Hermes plugin)"})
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
        if isinstance(reason, (TimeoutError, socket.timeout)):
            # A connect timeout also lands here; treated as maybe-sent to stay safe.
            raise _Transient("timeout") from exc
        raise _Transient(type(reason).__name__) from exc
    except (TimeoutError, socket.timeout) as exc:
        raise _Transient("timeout") from exc
    except (ConnectionError, http.client.HTTPException) as exc:
        raise _Transient(type(exc).__name__) from exc


def _rpc(method, params, tool=None):
    url, key = _env("TOMCRM_MCP_URL"), _env("TOMCRM_MCP_KEY")
    if not url or not key:
        raise RuntimeError("Agenda do Tom CRM não configurada")
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    retry_any = tool in _REPEATABLE
    for attempt in range(_ATTEMPTS):
        try:
            return _post(url, key, body)
        except (_NotSent, _Transient) as exc:
            retryable = isinstance(exc, _NotSent) or retry_any
            last = attempt == _ATTEMPTS - 1
            _log.warning("tomcrm_agenda %s attempt %d/%d failed: %s%s", tool or method, attempt + 1,
                         _ATTEMPTS, exc, "" if retryable and not last else " (giving up)")
            if not retryable or last:
                raise
            time.sleep(_BACKOFF[min(attempt, len(_BACKOFF) - 1)])
    raise RuntimeError("unreachable")


def _schemas():
    # Same definitions the CRM serves (tools/list); bundled so startup never depends on the network.
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "tools.json"), encoding="utf-8") as fh:
        return json.load(fh)


def _call(name, args):
    """One CRM tool call -> (ok, text). Not ok: the agenda failed or answered with an error."""
    try:
        data = _rpc("tools/call", {"name": name, "arguments": args or {}}, tool=name)
    except Exception as exc:  # noqa: BLE001 - the agent gets a plain message, never a trace
        _log.warning("tomcrm_agenda %s unavailable: %s", name, type(exc).__name__)
        return False, UNAVAILABLE
    if "error" in data:
        return False, "Erro na Agenda: " + str(data["error"].get("message", ""))
    result = data.get("result", {})
    text = "\n".join(c.get("text", "") for c in result.get("content", []) if c.get("type") == "text")
    return (False, "ERRO: " + text) if result.get("isError") else (True, text)


# ---------------------------------------------------------------- dates without agenda

def _today():
    try:
        from zoneinfo import ZoneInfo
        return _dt.datetime.now(ZoneInfo(_env("TOMCRM_TZ") or "America/Sao_Paulo")).date()
    except Exception:  # noqa: BLE001 - no tzdata: Brasília has had no DST since 2019
        return _dt.datetime.now(_dt.timezone(_dt.timedelta(hours=-3))).date()


def _date(value):
    try:
        return _dt.date.fromisoformat(str(value).strip())
    except (TypeError, ValueError):
        return None


def _blocks():
    """[(start, end)] from the profile's agenda-bloqueios.json; [] when absent or unreadable."""
    try:
        with open(_BLOCKS_FILE, encoding="utf-8") as fh:
            data = json.load(fh)
    except FileNotFoundError:
        return []
    except Exception as exc:  # noqa: BLE001 - never block the whole agenda because of this file
        _log.warning("tomcrm_agenda: unreadable %s (%s); continuing without blocked dates",
                     _BLOCKS_FILE, type(exc).__name__)
        return []
    items = data.get("bloqueios", []) if isinstance(data, dict) else data
    out = []
    for it in items if isinstance(items, list) else []:
        if isinstance(it, str):
            it = {"inicio": it}
        if not isinstance(it, dict):
            continue
        start = _date(it.get("inicio"))
        end = _date(it.get("fim") or it.get("inicio"))
        if start and end and end >= start:
            out.append((start, end))
    return sorted(out)


def _blocked(day, blocks):
    for start, end in blocks:
        if start <= day <= end:
            return start, end
    return None


def _next_open(day, blocks, touched):
    while True:
        b = _blocked(day, blocks)
        if not b:
            return day
        touched.add(b)
        day = b[1] + _dt.timedelta(days=1)


def _br(day):
    return day.strftime("%d/%m/%Y")


def _describe(block):
    start, end = block
    return _br(start) if start == end else "%s a %s" % (_br(start), _br(end))


def _drop_blocked_days(text, blocks, touched):
    """Removes the day lines that fall on blocked dates -> (text, days kept, last removed day)."""
    kept, days, last_removed = [], 0, None
    for line in text.splitlines():
        m = _DAY_LINE.match(line)
        day = _date(m.group(1)) if m else None
        if day:
            b = _blocked(day, blocks)
            if b:
                touched.add(b)
                last_removed = max(last_removed or day, day)
                continue
            days += 1
        kept.append(line)
    return "\n".join(kept), days, last_removed


def _note(touched):
    return ("\n\n(Sem agenda em: %s. Esses dias não podem ser oferecidos nem marcados. "
            "Não explique o motivo ao paciente.)" % "; ".join(_describe(b) for b in sorted(touched)))


def _free_slots(args, blocks):
    name = "agenda_horarios_livres"
    args = dict(args or {})
    touched = set()
    raw = args.get("data")
    start = _date(raw) if raw else _today()
    if start is not None:
        first = _next_open(start, blocks, touched)
        if first != start:
            args["data"] = first.isoformat()
    ok, text = _call(name, args)
    if not ok:
        return text
    filtered, days, last_removed = _drop_blocked_days(text, blocks, touched)
    tries = 0
    while days == 0 and last_removed and tries < _MAX_REQUERY:
        # Every day the CRM offered was blocked: look right after the block.
        tries += 1
        args["data"] = _next_open(last_removed + _dt.timedelta(days=1), blocks, touched).isoformat()
        ok, text = _call(name, args)
        if not ok:
            return text
        filtered, days, last_removed = _drop_blocked_days(text, blocks, touched)
    if days == 0 and last_removed:
        filtered = ("Nenhum horário livre fora das datas sem agenda neste período. "
                    "Consulte de novo a partir de %s." % _next_open(
                        last_removed + _dt.timedelta(days=1), blocks, touched).isoformat())
    return filtered + (_note(touched) if touched else "")


def _refuse_blocked(args, blocks):
    day = _date((args or {}).get("data"))
    b = _blocked(day, blocks) if day else None
    if not b:
        return None
    _log.info("tomcrm_agenda: refused booking on a date without agenda (%s)", day.isoformat())
    return ("NÃO MARCADO: não há agenda em %s (sem agenda em: %s). Nada foi alterado. Consulte os horários "
            "livres de novo e ofereça outras datas ao paciente, sem explicar o motivo." % (_br(day), _describe(b)))


def _make_handler(name):
    def call(args):
        blocks = _blocks()
        if blocks:
            if name == "agenda_horarios_livres":
                return _free_slots(args, blocks)
            if name in ("agenda_marcar", "agenda_remarcar"):
                refusal = _refuse_blocked(args, blocks)
                if refusal:
                    return refusal
        return _call(name, args)[1]

    async def handler(args, **kwargs):
        return await asyncio.to_thread(call, args)
    return handler


def register(ctx):
    for tool in _schemas():
        name = tool["name"]
        ctx.register_tool(
            name=name, toolset=TOOLSET, is_async=True,
            schema={"name": name, "description": tool.get("description", ""), "parameters": tool["inputSchema"]},
            handler=_make_handler(name),
            description=tool.get("description", ""),
        )
