#!/usr/bin/env python3
"""M4-01 probe: real model call, parallel Agent/Multitask dispatch, recovery read.

Reads the deployment API key from SWARM_API_KEY. Never prints credentials.
The prompts are fixed acceptance probes, not private user content.
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid

BASE = os.environ.get("SWARM_BASE", "http://127.0.0.1:18084").rstrip("/")
KEY = os.environ["SWARM_API_KEY"]
MODEL = os.environ.get("M401_MODEL", "deepseek-v4-flash")


def call(method: str, path: str, body=None, timeout: float = 180.0):
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(
        BASE + path,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {KEY}",
            "Content-Type": "application/json",
            "Accept": "application/json",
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


def session_state(logical_id: str) -> dict:
    status, payload = call("GET", f"/v1/agents/sessions/{logical_id}")
    return {"http": status, "session": payload}


def turns(logical_id: str) -> dict:
    status, payload = call(
        "GET", f"/v1/agents/sessions/{logical_id}/turns?limit=20&order=desc"
    )
    return {"http": status, "payload": payload}


def items(logical_id: str) -> dict:
    status, payload = call(
        "GET", f"/v1/agents/sessions/{logical_id}/items?limit=100&order=desc"
    )
    return {"http": status, "payload": payload}


def subagents(logical_id: str) -> dict:
    status, payload = call(
        "GET", f"/v1/agents/sessions/{logical_id}/subagents?limit=20&order=desc"
    )
    return {"http": status, "payload": payload}


def extract_text(payload) -> str:
    if not payload:
        return ""
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, list):
        return ""
    parts = []
    for item in data:
        if not isinstance(item, dict):
            continue
        if item.get("type") != "message" or item.get("role") != "assistant":
            continue
        content = item.get("content")
        if not isinstance(content, list):
            continue
        for block in content:
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                parts.append(block["text"])
    return "\n".join(parts).strip()


def summarize_items(payload) -> dict:
    data = payload.get("data") if isinstance(payload, dict) else []
    if not isinstance(data, list):
        data = []
    functions = []
    for item in data:
        if not isinstance(item, dict):
            continue
        if item.get("type") == "function_call":
            functions.append(
                {
                    "name": item.get("name"),
                    "call_id": item.get("call_id"),
                    "arguments": item.get("arguments"),
                }
            )
    return {
        "count": len(data),
        "types": sorted({str(item.get("type")) for item in data if isinstance(item, dict)}),
        "function_calls": functions,
        "assistant_text": extract_text(payload),
    }


def wait_idle(logical_id: str, deadline_s: float = 240.0) -> dict:
    deadline = time.monotonic() + deadline_s
    last = {}
    while time.monotonic() < deadline:
        last = session_state(logical_id)
        session = last.get("session") or {}
        status = session.get("status")
        if status in ("idle", "failed", "requires_action"):
            return last
        time.sleep(2)
    return last


def create(logical_id: str, prompt: str, cwd: str = "/var/lib/peri-swarm/workspace"):
    body = {
        "logicalId": logical_id,
        "cwd": cwd,
        "model": MODEL,
        "environment": {"type": "none"},
        "metadata": {"probe": "m4-01"},
        "input": prompt,
    }
    return call("POST", "/v1/agents/sessions", body)


def main() -> int:
    stage = sys.argv[1] if len(sys.argv) > 1 else "all"
    result = {"stage": stage, "base": BASE}
    if stage in ("create-real", "all"):
        logical_id = f"agent-m401-real-{uuid.uuid4().hex[:12]}"
        prompt = (
            "M4-01 real-model probe. Reply with exactly one compact JSON line, no markdown: "
            '{"probe":"m4-01","sum":<integer 37+58>,"word":"<one short word>"} '
            "Do not call tools. Do not add any text after the JSON."
        )
        status, payload = create(logical_id, prompt)
        result["real"] = {
            "logical_id": logical_id,
            "create_http": status,
            "create": payload,
        }
        if status < 300:
            result["real"]["final"] = wait_idle(logical_id)
            result["real"]["turns"] = turns(logical_id)
            result["real"]["items"] = summarize_items(items(logical_id)["payload"])
    if stage in ("multitask", "all"):
        logical_id = f"agent-m401-mt-{uuid.uuid4().hex[:12]}"
        prompt = (
            "Use the Multitask pattern for two independent tasks. This deployment's "
            "agent catalog is not assembled, so use the Agent tool with fork=true. "
            "Launch exactly two background subagents in the same turn; do not do the "
            "work yourself and do not launch duplicates.\n"
            "Task A (scope goal-alpha): compute 17*23 and return one line: "
            "A=<value>; steps=<multiplication>.\n"
            "Task B (scope goal-beta): compute 29*31 and return one line: "
            "B=<value>; steps=<multiplication>.\n"
            "Wait for both completion notices, then report both results in one short reply."
        )
        status, payload = create(logical_id, prompt)
        result["multitask"] = {
            "logical_id": logical_id,
            "create_http": status,
            "create": payload,
        }
        if status < 300:
            # Disconnect an SSE reader early; execution must continue.
            sse_error = None
            try:
                request = urllib.request.Request(
                    BASE + f"/v1/agents/sessions/{logical_id}/events?afterSeq=0",
                    headers={
                        "Authorization": f"Bearer {KEY}",
                        "Accept": "text/event-stream",
                    },
                )
                with urllib.request.urlopen(request, timeout=2) as response:
                    response.read(64)
            except Exception as error:  # timeout/connection close is expected
                sse_error = type(error).__name__
            result["multitask"]["sse_disconnect"] = sse_error
            result["multitask"]["final"] = wait_idle(logical_id, 300)
            result["multitask"]["turns"] = turns(logical_id)
            result["multitask"]["items"] = summarize_items(items(logical_id)["payload"])
            result["multitask"]["subagents"] = subagents(logical_id)
    if stage == "state":
        for logical_id in sys.argv[2:]:
            result.setdefault("states", {})[logical_id] = {
                "session": session_state(logical_id),
                "turns": turns(logical_id),
                "items": summarize_items(items(logical_id)["payload"]),
                "subagents": subagents(logical_id),
            }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
