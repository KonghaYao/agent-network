#!/usr/bin/env python3
"""Read-only M4-01 verification: session/turn/item/subagent facts after a run.

Reads SWARM_API_KEY from the environment. Emits a sanitized JSON document:
no credentials, no provider keys, no full private prompts. The acceptance
prompts are fixed probes.
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request

BASE = os.environ.get("SWARM_BASE", "http://127.0.0.1:18084").rstrip("/")
KEY = os.environ["SWARM_API_KEY"]


def get(path: str, accept: str = "application/json"):
    request = urllib.request.Request(
        BASE + path, headers={"Authorization": f"Bearer {KEY}", "Accept": accept}
    )
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            raw = response.read()
            return response.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as error:
        raw = error.read()
        try:
            payload = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            payload = {"raw": raw.decode("utf-8", "replace")[:300]}
        return error.code, payload


def assistant_text(data) -> str:
    parts = []
    for item in data or []:
        if not isinstance(item, dict) or item.get("type") != "message":
            continue
        if item.get("role") != "assistant":
            continue
        for block in item.get("content") or []:
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                parts.append(block["text"])
    return "\n".join(parts).strip()


def sanitize_item(item: dict) -> dict:
    kind = item.get("type") or item.get("kind")
    out = {
        "type": kind,
        "id": item.get("id"),
        "seq": item.get("seq"),
        "turn_id": item.get("turn_id"),
        "call_id": item.get("call_id"),
        "name": item.get("name"),
        "status": item.get("status"),
    }
    if kind == "message" and item.get("role") == "assistant":
        texts = [
            block.get("text")
            for block in item.get("content") or []
            if isinstance(block, dict) and isinstance(block.get("text"), str)
        ]
        out["text"] = "\n".join(texts)[:2000]
    if kind == "function_call":
        args = item.get("arguments")
        out["arguments"] = args if isinstance(args, dict) else None
    if kind == "function_call_output":
        out["output"] = str(item.get("output"))[:1000]
    return out


def sanitize_raw_item(item: dict) -> dict:
    payload = item.get("payload") or {}
    kind = item.get("kind")
    out = {"kind": kind, "seq": item.get("seq"), "id": item.get("id")}
    if kind == "tool_call":
        out.update(
            {
                "tool_call_id": payload.get("toolCallId"),
                "title": payload.get("title"),
                "status": payload.get("status"),
                "has_input": isinstance(payload.get("input"), dict),
                "description": (payload.get("input") or {}).get("description"),
            }
        )
    elif kind == "tool_result":
        out.update(
            {
                "tool_call_id": payload.get("toolCallId"),
                "title": payload.get("title"),
                "status": payload.get("status"),
                "output": str(payload.get("output"))[:1000],
            }
        )
    elif kind == "receipt":
        event = payload.get("event") or {}
        value = event.get("value") or {}
        out.update(
            {
                "event": event.get("type"),
                "instance_id": value.get("instance_id"),
                "agent_name": value.get("agent_name"),
                "result": value.get("result"),
                "is_error": value.get("is_error"),
            }
        )
    return out


def verify(logical_id: str) -> dict:
    session_status, session = get(f"/v1/agents/sessions/{logical_id}")
    turns_status, turns = get(f"/v1/agents/sessions/{logical_id}/turns?limit=20&order=desc")
    items_status, items = get(f"/v1/agents/sessions/{logical_id}/items?limit=100&order=desc")
    sub_status, subagents = get(
        f"/v1/agents/sessions/{logical_id}/subagents?limit=20&order=desc"
    )

    data = (items or {}).get("data") or []
    raw = (items or {}).get("items") or []
    agent_calls = [
        item for item in data if item.get("type") == "function_call" and item.get("name") == "Agent"
    ]
    call_ids = sorted({item.get("call_id") for item in agent_calls if item.get("call_id")})
    tool_calls = [sanitize_raw_item(item) for item in raw if item.get("kind") == "tool_call"]
    receipts = [sanitize_raw_item(item) for item in raw if item.get("kind") == "receipt"]
    threads = (subagents or {}).get("data") or []
    thread_ids = sorted({thread.get("id") for thread in threads if thread.get("id")})
    results = [receipt.get("result") for receipt in receipts if receipt.get("result")]

    duplicate_check = {
        "distinct_agent_call_ids": call_ids,
        "agent_function_call_items": len(agent_calls),
        "raw_agent_tool_call_rows": len(tool_calls),
        "subagent_threads": len(threads),
        "subagent_thread_ids": thread_ids,
        "subagent_stopped_receipts": len(receipts),
        "no_duplicate_dispatch": (
            len(call_ids) == 2
            and len(thread_ids) == 2
            and len(receipts) == 2
            and len(tool_calls) >= 2
        ),
        "duplicate_projection_note": (
            "The item projection may repeat the same call_id across an in-progress "
            "and a completed function_call frame; this is not a second dispatch. "
            "Threads and subagent_stopped receipts are the dispatch authority."
        ),
    }
    return {
        "logical_id": logical_id,
        "http": {
            "session": session_status,
            "turns": turns_status,
            "items": items_status,
            "subagents": sub_status,
        },
        "session": {
            key: (session or {}).get(key)
            for key in (
                "id",
                "rootSessionId",
                "state",
                "status",
                "cwd",
                "lastItemSeq",
                "created_at",
                "last_active_at",
                "agent",
                "environment",
                "usage",
                "error",
            )
        },
        "turns": [
            {
                key: turn.get(key)
                for key in (
                    "id",
                    "status",
                    "created_at",
                    "started_at",
                    "completed_at",
                    "subagent_id",
                    "error",
                    "usage",
                )
            }
            for turn in (turns or {}).get("data") or []
        ],
        "items": {
            "data_count": len(data),
            "raw_count": len(raw),
            "assistant_text": assistant_text(data),
            "function_calls": [sanitize_item(item) for item in agent_calls],
            "raw_agent_tool_calls": tool_calls,
            "receipts": receipts,
        },
        "subagents": [
            {
                key: thread.get(key)
                for key in (
                    "id",
                    "parent_agent_id",
                    "name",
                    "status",
                    "opened_at",
                    "closed_at",
                )
            }
            for thread in threads
        ],
        "subagent_results": results,
        "duplicate_check": duplicate_check,
    }


def main() -> int:
    ids = sys.argv[1:]
    if not ids:
        raise SystemExit("usage: verify.py <logicalId> [...]")
    print(json.dumps({logical_id: verify(logical_id) for logical_id in ids}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
