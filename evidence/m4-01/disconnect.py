#!/usr/bin/env python3
"""Close an SSE reader early, then read the same session over plain HTTP."""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.request

BASE = os.environ.get("SWARM_BASE", "http://127.0.0.1:18084").rstrip("/")
KEY = os.environ["SWARM_API_KEY"]


def get_json(path: str):
    request = urllib.request.Request(
        BASE + path, headers={"Authorization": f"Bearer {KEY}", "Accept": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def main() -> int:
    logical_id = sys.argv[1]
    result = {"logical_id": logical_id}
    started = time.monotonic()
    try:
        request = urllib.request.Request(
            BASE + f"/v1/agents/sessions/{logical_id}/events?afterSeq=0",
            headers={"Authorization": f"Bearer {KEY}", "Accept": "text/event-stream"},
        )
        with urllib.request.urlopen(request, timeout=2) as response:
            chunk = response.read(64)
            result["sse"] = {
                "http": response.status,
                "content_type": response.headers.get("Content-Type"),
                "bytes_before_close": len(chunk),
                "first_bytes_hex": chunk[:32].hex(),
                "closed_by_client": True,
            }
    except Exception as error:  # noqa: BLE001 - record the disconnect outcome
        result["sse"] = {
            "error_type": type(error).__name__,
            "error": str(error)[:200],
            "closed_by_client": True,
        }
    result["sse"]["elapsed_ms"] = round((time.monotonic() - started) * 1000)
    # Read-after-disconnect: the session, turn and item facts must remain available.
    session = get_json(f"/v1/agents/sessions/{logical_id}")
    turns = get_json(f"/v1/agents/sessions/{logical_id}/turns?limit=20&order=desc")
    items = get_json(f"/v1/agents/sessions/{logical_id}/items?limit=100&order=desc")
    result["after_disconnect"] = {
        "session_status": session.get("status"),
        "last_item_seq": session.get("lastItemSeq"),
        "turn_statuses": [turn.get("status") for turn in turns.get("data") or []],
        "item_count": len(items.get("data") or []),
        "assistant_text": "\n".join(
            block.get("text", "")
            for item in items.get("data") or []
            if item.get("type") == "message" and item.get("role") == "assistant"
            for block in item.get("content") or []
            if isinstance(block, dict)
        )[:800],
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
