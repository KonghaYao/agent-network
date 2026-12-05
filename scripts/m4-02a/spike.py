#!/usr/bin/env python3
"""M4-02a Peri-Swarm per-session MCP spike.

Creates a real Swarm session whose `agent.tools` carries an HTTP MCP server
pointing at the V2 app, with an Agent Bearer token in the transport headers.
The prompt asks the real model to call `network_me`; the script reads the
resulting function call/output from Swarm items.

Inputs come from runtime env files or environment variables. Tokens, secrets
and raw session payloads are never written to stdout/evidence.

Run on the target host (uses `docker logs` for leak checks).
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

DEFAULT_BASE = "http://127.0.0.1:18084"
DEFAULT_MCP_URL = "http://app:18090/mcp"
DEFAULT_MODEL = "deepseek-v4-flash"
DEFAULT_TOKEN_ENDPOINT = "http://127.0.0.1:18081/oidc/token"
RESOURCE = "https://v2.net.peri-code.dev/api"
ORGANIZATION_ID = "mbprd6p0bkvy"
SCOPES = "network:read network:write task:read task:write file:read file:write"
AGENT_ENV_KEYS = {
    "a": ("AGENT_1_APP_ID", "AGENT_1_APP_SECRET", "AGENT_1_NAME"),
    "b": ("AGENT_2_APP_ID", "AGENT_2_APP_SECRET", "AGENT_2_NAME"),
}
SENSITIVE_KEYS = {
    "authorization",
    "headers",
    "instructions",
    "input",
    "prompt",
    "token",
    "access_token",
    "client_secret",
}


def read_env_file(path: str) -> dict[str, str]:
    values: dict[str, str] = {}
    with open(path, "r", encoding="utf-8") as handle:
        for line in handle:
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or "=" not in stripped:
                continue
            key, _, value = stripped.partition("=")
            values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def require(value: str | None, name: str) -> str:
    if not value:
        raise SystemExit(f"{name} is required")
    return value


def token_for(agent: str, env: dict[str, str], endpoint: str) -> tuple[str, dict]:
    id_key, secret_key, name_key = AGENT_ENV_KEYS[agent]
    client_id = require(env.get(id_key), id_key)
    client_secret = require(env.get(secret_key), secret_key)
    body = urllib.parse.urlencode(
        {
            "grant_type": "client_credentials",
            "resource": RESOURCE,
            "organization_id": ORGANIZATION_ID,
            "scope": SCOPES,
        }
    ).encode()
    request = urllib.request.Request(
        endpoint,
        data=body,
        headers={
            "Authorization": "Basic "
            + base64.b64encode(f"{client_id}:{client_secret}".encode()).decode(),
            "Content-Type": "application/x-www-form-urlencoded",
        },
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        payload = json.load(response)
    token = payload.get("access_token")
    if not isinstance(token, str) or not token:
        raise SystemExit("token endpoint returned no access_token")
    claims = decode_claims(token)
    return token, {
        "label": agent,
        "name": env.get(name_key),
        "app_id": client_id,
        "token_length": len(token),
        "token_sha256_8": hashlib.sha256(token.encode()).hexdigest()[:8],
        "claims": {
            "sub": claims.get("sub"),
            "aud": claims.get("aud"),
            "organization_id": claims.get("organization_id"),
            "scope": claims.get("scope"),
            "exp": claims.get("exp"),
        },
    }


def decode_claims(token: str) -> dict:
    try:
        segment = token.split(".")[1]
        segment += "=" * (-len(segment) % 4)
        return json.loads(base64.urlsafe_b64decode(segment))
    except Exception:  # noqa: BLE001 - claims are diagnostic only
        return {}


def http_json(
    method: str,
    url: str,
    body: object | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 240.0,
) -> tuple[int, object]:
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Accept": "application/json",
            **({} if data is None else {"Content-Type": "application/json"}),
            **(headers or {}),
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
            return response.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as error:
        raw = error.read()
        try:
            payload = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            payload = {"raw": raw.decode("utf-8", "replace")[:500]}
        return error.code, payload


def swarm_call(
    base: str, key: str, method: str, path: str, body: object | None = None
) -> tuple[int, object]:
    return http_json(
        method,
        base.rstrip("/") + path,
        body,
        {"Authorization": f"Bearer {key}"},
    )


def direct_network_me(mcp_url: str, token: str) -> dict:
    """Independent identity baseline; the real assertion is the model tool call."""
    payload = {
        "jsonrpc": "2.0",
        "id": str(uuid.uuid4()),
        "method": "tools/call",
        "params": {
            "name": "network_me",
            "arguments": {},
            "_meta": {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": {
                    "name": "m4-02a-spike",
                    "version": "0.1.0",
                },
                "io.modelcontextprotocol/clientCapabilities": {},
            },
        },
    }
    status, response = http_json(
        "POST",
        mcp_url,
        payload,
        {
            "Authorization": f"Bearer {token}",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "tools/call",
            "mcp-name": "network_me",
        },
        30,
    )
    result = response.get("result") if isinstance(response, dict) else None
    text = ""
    if isinstance(result, dict):
        for block in result.get("content") or []:
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                text = block["text"]
                break
    parsed = None
    try:
        parsed = json.loads(text) if text else None
    except json.JSONDecodeError:
        parsed = None
    return {
        "http": status,
        "is_error": bool(isinstance(result, dict) and result.get("isError")),
        "user_id": parsed.get("user_id") if isinstance(parsed, dict) else None,
        "error": response.get("error") if isinstance(response, dict) else None,
    }


def build_payload(
    logical_id: str,
    agent: str,
    model: str,
    mcp_url: str,
    token: str,
    nonce: str,
) -> dict:
    prompt = (
        "Connectivity probe. Call the MCP tool named network_me exactly once with "
        "an empty arguments object. Do not guess the result. After the tool returns, "
        "reply with exactly one compact JSON line and no markdown: "
        f'{{"probe":"m4-02a","nonce":"{nonce}","user_id":"<user_id from the tool result>"}}'
    )
    instructions = (
        "You are an M4-02a connectivity probe. The only allowed action is one call "
        "to the MCP tool network_me; then report its user_id exactly."
    )
    mcp_tool = {
        "type": "mcp",
        "server_label": "webots_v2",
        "transport": {
            "type": "http",
            "server_url": mcp_url,
            "headers": [{"name": "Authorization", "value": f"Bearer {token}"}],
        },
        "allowed_tools": ["network_me"],
        "require_approval": "never",
    }
    return {
        "logicalId": logical_id,
        "cwd": "/var/lib/peri-swarm/workspace",
        "environment": {"type": "none"},
        "metadata": {"probe": "m4-02a", "agent": agent},
        "input": prompt,
        "agent": {
            "model": model,
            "instructions": instructions,
            "tools": [mcp_tool],
        },
    }


def wait_idle(base: str, key: str, logical_id: str, min_seq: int, timeout: float) -> dict:
    deadline = time.monotonic() + timeout
    last: dict = {}
    while time.monotonic() < deadline:
        status, session = swarm_call(base, key, "GET", f"/v1/agents/sessions/{logical_id}")
        last = {"http": status, "session": session}
        state = session.get("status") if isinstance(session, dict) else None
        seq = session.get("lastItemSeq") if isinstance(session, dict) else None
        if state in (
            "idle",
            "failed",
            "requires_action",
            "completed",
            "canceled",
            "cancelled",
            "error",
        ) and isinstance(seq, int) and seq >= min_seq:
            return last
        time.sleep(2)
    return last


def latest_turn(base: str, key: str, logical_id: str) -> str | None:
    status, payload = swarm_call(
        base, key, "GET", f"/v1/agents/sessions/{logical_id}/turns?limit=1&order=desc"
    )
    data = payload.get("data") if isinstance(payload, dict) else None
    if status < 300 and isinstance(data, list) and data:
        turn = data[0]
        if isinstance(turn, dict):
            return turn.get("id") or turn.get("turn_id")
    return None


def items_for(base: str, key: str, logical_id: str) -> list[dict]:
    status, payload = swarm_call(
        base,
        key,
        "GET",
        f"/v1/agents/sessions/{logical_id}/items?limit=200&order=asc",
    )
    if status >= 300 or not isinstance(payload, dict):
        return []
    data = payload.get("data")
    return data if isinstance(data, list) else []


def find_user_id(value: object) -> str | None:
    if isinstance(value, dict):
        candidate = value.get("user_id")
        if isinstance(candidate, str) and candidate:
            return candidate
        for nested in value.values():
            found = find_user_id(nested)
            if found:
                return found
    if isinstance(value, list):
        for nested in value:
            found = find_user_id(nested)
            if found:
                return found
    if isinstance(value, str):
        try:
            return find_user_id(json.loads(value))
        except json.JSONDecodeError:
            match = re.search(r'"user_id"\s*:\s*"([^"]+)"', value)
            return match.group(1) if match else None
    return None


def assistant_text(items: list[dict]) -> str:
    parts = []
    for item in items:
        if item.get("type") != "message" or item.get("role") != "assistant":
            continue
        for block in item.get("content") or []:
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                parts.append(block["text"])
    return "\n".join(parts).strip()


def docker_logs(container: str, since: str | None = None) -> str:
    args = ["docker", "logs"]
    if since:
        args += ["--since", since]
    args.append(container)
    process = subprocess.run(args, capture_output=True, text=True, check=False)
    return (process.stdout or "") + (process.stderr or "")


def log_evidence(
    container: str, since: str | None, token: str, mcp_counts: bool
) -> dict:
    text = docker_logs(container, since)
    result = {"container": container, "since": since, "token_in_log": token in text}
    if mcp_counts:
        requests = [
            line
            for line in text.splitlines()
            if '"path":"/mcp"' in line and '"event":"http_request"' in line
        ]
        result["mcp_requests"] = len(requests)
        result["mcp_200"] = sum(1 for line in requests if '"status":200' in line)
        result["auth_denied"] = text.count("mcp_auth_denied")
    return result


def sanitize(value: object, token: str, key: str | None = None) -> object:
    if key is not None and key.lower() in SENSITIVE_KEYS:
        if key.lower() == "headers" and isinstance(value, list):
            redacted = []
            for header in value:
                if isinstance(header, dict):
                    redacted.append(
                        {
                            "name": header.get("name"),
                            "value": "[REDACTED]" if header.get("value") else None,
                        }
                    )
            return redacted
        return "[REDACTED]"
    if isinstance(value, dict):
        return {k: sanitize(v, token, k) for k, v in value.items()}
    if isinstance(value, list):
        return [sanitize(item, token) for item in value]
    if isinstance(value, str):
        if token and token in value:
            return value.replace(token, "[REDACTED]")
        return value if len(value) <= 4000 else value[:4000] + "…[truncated]"
    return value


def is_network_me(name: object) -> bool:
    """Peri exposes MCP tools as `mcp__<server_label>__<tool>`."""
    return isinstance(name, str) and (name == "network_me" or name.endswith("__network_me"))


def analyse_turn(items: list[dict], turn_id: str | None) -> dict:
    selected = [item for item in items if turn_id is None or item.get("turn_id") == turn_id]
    calls: list[dict] = []
    outputs: dict[str, dict] = {}
    for item in selected:
        if item.get("type") == "function_call" and is_network_me(item.get("name")):
            calls.append(item)
        if item.get("type") == "function_call_output":
            outputs[str(item.get("call_id"))] = item
    records = []
    for call in calls:
        output = outputs.get(str(call.get("call_id"))) or {}
        records.append(
            {
                "name": call.get("name"),
                "call_id": call.get("call_id"),
                "arguments": call.get("arguments"),
                "status": call.get("status"),
                "output_user_id": find_user_id(output.get("output")),
                "output_error": output.get("error"),
                "output_excerpt": str(output.get("output"))[:500] if output else None,
            }
        )
    return {
        "turn_id": turn_id,
        "item_count": len(selected),
        "function_call_names": sorted(
            {
                str(item.get("name"))
                for item in selected
                if item.get("type") == "function_call"
            }
        ),
        "function_calls": records,
        "assistant_text": assistant_text(selected),
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=["create", "attach", "report"])
    parser.add_argument("--agent", choices=["a", "b"], required=True)
    parser.add_argument("--agents-env", required=True)
    parser.add_argument("--swarm-env", required=True)
    parser.add_argument("--base", default=DEFAULT_BASE)
    parser.add_argument("--mcp-url", default=DEFAULT_MCP_URL)
    parser.add_argument("--direct-url", default="http://127.0.0.1:18090/mcp")
    parser.add_argument("--token-endpoint", default=DEFAULT_TOKEN_ENDPOINT)
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--logical-id", default=None)
    parser.add_argument("--wait-seconds", type=float, default=240.0)
    parser.add_argument("--app-container", default="wbnext-m1-app-1")
    parser.add_argument("--swarm-container", default="wbnext-m1-swarm-peri-swarm-1")
    args = parser.parse_args()

    agents_env = read_env_file(args.agents_env)
    swarm_env = read_env_file(args.swarm_env)
    swarm_key = require(swarm_env.get("SWARM_API_KEY"), "SWARM_API_KEY")
    token, agent_info = token_for(args.agent, agents_env, args.token_endpoint)

    result: dict = {
        "stage": args.stage,
        "agent": agent_info,
        "swarm_base": args.base,
        "mcp_url": args.mcp_url,
        "model": args.model,
    }
    result["direct_identity"] = direct_network_me(args.direct_url, token)
    result["direct_url"] = args.direct_url
    since = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 5))

    nonce = uuid.uuid4().hex[:12]
    if args.stage == "create":
        logical_id = args.logical_id or f"m4-02a-{args.agent}-{uuid.uuid4().hex[:12]}"
    else:
        logical_id = require(args.logical_id, "--logical-id for attach")

    payload = build_payload(logical_id, args.agent, args.model, args.mcp_url, token, nonce)
    result["session_payload"] = sanitize(payload, token)
    result["session_payload"]["input"] = (
        "Connectivity probe. Call network_me once and report its user_id with nonce."
    )
    result["nonce"] = nonce

    if args.stage == "create":
        status, created = swarm_call(args.base, swarm_key, "POST", "/v1/agents/sessions", payload)
        result["create_http"] = status
        result["create_error"] = created.get("error") if isinstance(created, dict) else None
        if status >= 300:
            result["ok"] = False
            json.dump(result, sys.stdout, ensure_ascii=False, indent=2)
            sys.stdout.write("\n")
            return 2
        session = created
        min_seq = max(1, int((session or {}).get("lastItemSeq") or 0))
    elif args.stage == "report":
        status, session = swarm_call(
            args.base, swarm_key, "GET", f"/v1/agents/sessions/{logical_id}"
        )
        result["report_http"] = status
        if status >= 300:
            result["ok"] = False
            json.dump(result, sys.stdout, ensure_ascii=False, indent=2)
            sys.stdout.write("\n")
            return 2
        result["session_payload"] = None
        result["nonce"] = None
        nonce = ""
    else:
        status, session = swarm_call(
            args.base, swarm_key, "GET", f"/v1/agents/sessions/{logical_id}"
        )
        result["attach_http"] = status
        if status >= 300:
            result["ok"] = False
            json.dump(result, sys.stdout, ensure_ascii=False, indent=2)
            sys.stdout.write("\n")
            return 2
        before_seq = session.get("lastItemSeq") if isinstance(session, dict) else 0
        before_root = session.get("rootSessionId") if isinstance(session, dict) else None
        result["before_attach"] = {"root_session_id": before_root, "last_item_seq": before_seq}
        event_body = {
            "events": [
                {
                    "type": "agent.session.input.message",
                    "input": [
                        {
                            "role": "user",
                            "content": [{"type": "input_text", "text": payload["input"]}],
                        }
                    ],
                }
            ]
        }
        event_status, receipt = swarm_call(
            args.base,
            swarm_key,
            "POST",
            f"/v1/agents/sessions/{logical_id}/events",
            event_body,
        )
        result["event_http"] = event_status
        result["event_receipt"] = sanitize(receipt, token)
        min_seq = int(before_seq or 0) + 1

    if args.stage == "report":
        final = {"http": result["report_http"], "session": session}
    else:
        final = wait_idle(
            args.base,
            swarm_key,
            logical_id,
            min_seq,
            args.wait_seconds,
        )
    final_session = final.get("session") or {}
    result["session"] = {
        "http": final.get("http"),
        "logical_id": final_session.get("logicalId") or logical_id,
        "root_session_id": final_session.get("rootSessionId"),
        "status": final_session.get("status"),
        "state": final_session.get("state"),
        "last_item_seq": final_session.get("lastItemSeq"),
        "usage_calls": (final_session.get("usage") or {}).get("calls"),
        "error": final_session.get("error"),
        "required_actions": [
            action.get("type") if isinstance(action, dict) else action
            for action in final_session.get("required_actions") or []
        ],
    }
    result["root_session_stable"] = (
        result["session"]["root_session_id"] == result.get("before_attach", {}).get("root_session_id")
        if args.stage == "attach"
        else None
    )

    turn_id = latest_turn(args.base, swarm_key, logical_id)
    items = items_for(args.base, swarm_key, logical_id)
    result["turn"] = analyse_turn(items, turn_id)

    calls = result["turn"]["function_calls"]
    result["checks"] = {
        "model_function_call": bool(calls),
        "tool_name_network_me": any(is_network_me(call["name"]) for call in calls),
        "assistant_nonce": nonce in (result["turn"]["assistant_text"] or ""),
        "assistant_user_id": any(
            call["output_user_id"] and call["output_user_id"] in (result["turn"]["assistant_text"] or "")
            for call in calls
        ),
        "tool_user_id_matches_direct": all(
            call["output_user_id"] == result["direct_identity"]["user_id"] for call in calls
        )
        if calls
        else False,
        "tool_user_id": calls[0]["output_user_id"] if calls else None,
        "direct_user_id": result["direct_identity"]["user_id"],
    }

    result["app_log"] = log_evidence(args.app_container, since, token, True)
    result["swarm_log"] = log_evidence(args.swarm_container, since, token, False)
    result["ok"] = all(
        result["checks"][name]
        for name in (
            "model_function_call",
            "tool_name_network_me",
            "tool_user_id_matches_direct",
        )
    ) and not result["app_log"]["token_in_log"] and not result["swarm_log"]["token_in_log"]

    json.dump(result, sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")
    return 0 if result["ok"] else 3


if __name__ == "__main__":
    raise SystemExit(main())
