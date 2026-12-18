"""Tom CRM Pedidos tools for an AG LABS managed agent.

Thin client of the CRM's MCP endpoint (/api/aglabs/mcp): the tool list and
the rules (the customer of the conversation, the team notice) live in the
CRM. Configured by env: TOMCRM_MCP_URL and TOMCRM_MCP_KEY.

Network hiccups (a DNS lookup that times out, a refused connection) must not
turn into "orders are down" for the customer, so calls are retried:
- every tool retries when the request never left this machine (DNS or
  connection failure), which cannot duplicate an order;
- read-only tools also retry on timeouts and on 5xx/429 answers.
"""
import asyncio
import http.client
import json
import logging
import os
import socket
import time
import urllib.error
import urllib.request

TOOLSET = "tomcrm_pedidos"
_TIMEOUT = 20
_ATTEMPTS = 3
_BACKOFF = (1.0, 2.0)
# Tools that only read: safe to repeat after any failure.
_READ_ONLY = {"pedidos_do_cliente"}

_PROFILE_HOME = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
_log = logging.getLogger("tomcrm_pedidos")

UNAVAILABLE = (
    "Pedidos não respondeu, mesmo tentando de novo. Diga ao cliente que a "
    "equipe vai confirmar o pedido e passe a conversa para a equipe."
)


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
        "User-Agent": "tomcrm-pedidos/1.1 (AG LABS Hermes plugin)"})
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
        raise RuntimeError("Pedidos do Tom CRM não configurado")
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    retry_any = tool in _READ_ONLY
    for attempt in range(_ATTEMPTS):
        try:
            return _post(url, key, body)
        except (_NotSent, _Transient) as exc:
            retryable = isinstance(exc, _NotSent) or retry_any
            last = attempt == _ATTEMPTS - 1
            _log.warning("tomcrm_pedidos %s attempt %d/%d failed: %s%s", tool or method, attempt + 1,
                         _ATTEMPTS, exc, "" if retryable and not last else " (giving up)")
            if not retryable or last:
                raise
            time.sleep(_BACKOFF[min(attempt, len(_BACKOFF) - 1)])
    raise RuntimeError("unreachable")


def _schemas():
    # Same definitions the CRM serves (tools/list); bundled so startup never depends on the network.
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "tools.json"), encoding="utf-8") as fh:
        return json.load(fh)


def _make_handler(name):
    def call(args):
        try:
            data = _rpc("tools/call", {"name": name, "arguments": args or {}}, tool=name)
        except Exception as exc:  # noqa: BLE001 - the agent gets a plain message, never a trace
            _log.warning("tomcrm_pedidos %s unavailable: %s", name, type(exc).__name__)
            return UNAVAILABLE
        if "error" in data:
            return "Erro em Pedidos: " + str(data["error"].get("message", ""))
        result = data.get("result", {})
        text = "\n".join(c.get("text", "") for c in result.get("content", []) if c.get("type") == "text")
        return ("ERRO: " + text) if result.get("isError") else text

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
