#!/usr/bin/env python3
"""m6-30 UI acceptance: persistent send outbox and lost-response reconciliation.

Logs in as the real m6_jia account, opens the direct room with m6_yi, and
simulates:
1. a committed POST whose response is lost; after reload the outbox asks
   send-status and clears without a second POST;
2. a 503 failure that survives reload; retry from the outbox bar sends the
   same clientMessageId once.

No group message is sent. Each marker is unique; DB assertions prove one row per
clientMessageId.
"""
from __future__ import annotations

import json
import re
import subprocess
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "evidence" / "m6" / "m6-30-attachment-outbox"
UI_DIR = EVIDENCE / "ui"
UI_DIR.mkdir(parents=True, exist_ok=True)

APP = "https://tmp-1.peri-code.dev"
AUTH = "https://auth.peri-code.dev"
acceptance = json.loads((EVIDENCE / "acceptance.json").read_text())
ROOM_ID = acceptance["roomId"]

PASSWORD = subprocess.check_output(
    [
        "ssh",
        "webots",
        "python3 -c \"import re;print(re.search(r'M6_HUMAN_M6_JIA_PASSWORD=(.*)',open('/opt/webots-next-m6/logto-humans.env').read()).group(1).strip())\"",
    ],
    text=True,
).strip()

results: list[dict] = []


def check(cid: str, name: str, ok: bool, detail: dict | None = None) -> None:
    row = {"id": cid, "name": name, "ok": bool(ok), "detail": detail or {}}
    results.append(row)
    print(json.dumps(row, ensure_ascii=False), flush=True)


def login(context):
    page = context.new_page()
    page.goto(APP + "/", wait_until="networkidle", timeout=90000)
    if not page.url.startswith(AUTH):
        page.get_by_text("使用 Logto 登录").click()
        page.wait_for_load_state("networkidle", timeout=90000)
    page.locator("input[name=identifier]").fill("m6_jia")
    page.locator("input[name=password]").fill(PASSWORD)
    page.get_by_role("button", name="登录").click()
    for _ in range(90):
        if page.url.startswith(APP) and not page.url.startswith(AUTH):
            break
        page.wait_for_timeout(1000)
    else:
        raise RuntimeError(f"login did not return to the app: {page.url}")
    page.wait_for_load_state("domcontentloaded")
    page.wait_for_timeout(1500)
    return page


def psql(sql: str) -> list[list[str]]:
    escaped = sql.replace("'", "'\\''")
    text = subprocess.check_output(
        [
            "ssh",
            "webots",
            f"docker exec wbnext-m6-postgres-1 psql -U webots_app -d webots -At -F '|' -c '{escaped}'",
        ],
        text=True,
    )
    return [line.split("|") for line in text.strip().split("\n") if line]


def db_count(client_message_id: str) -> int:
    rows = psql(
        "select count(*) from webots.messages "
        f"where client_message_id='{client_message_id}'"
    )
    return int(rows[0][0]) if rows else -1


def open_room(page):
    page.goto(f"{APP}/messages/{ROOM_ID}", wait_until="domcontentloaded", timeout=90000)
    page.get_by_label("消息正文").wait_for(state="visible", timeout=60000)
    page.wait_for_timeout(1000)


def send_marker(page, marker: str) -> None:
    textarea = page.get_by_label("消息正文")
    textarea.fill(marker)
    textarea.press("Enter")


def wait_outbox_visible(page, timeout=60000):
    bar = page.get_by_test_id("message-outbox-bar")
    bar.wait_for(state="visible", timeout=timeout)
    return bar


def wait_outbox_gone(page, timeout=60000):
    page.get_by_test_id("message-outbox-bar").wait_for(state="detached", timeout=timeout)


with sync_playwright() as p:
    browser = p.chromium.launch(
        headless=True,
        executable_path=CHROME,
        args=["--no-proxy-server"],
    )
    context = browser.new_context(
        ignore_https_errors=True,
        viewport={"width": 1440, "height": 960},
        locale="zh-CN",
    )
    page = login(context)

    # --- 1. commit succeeds, response is lost -------------------------------
    marker = f"m6-30 UI 响应丢失 {int(time.time() * 1000)}"
    posts: list[dict] = []

    def lose_response(route):
        request = route.request
        if (
            request.method == "POST"
            and re.search(r"/api/network/rooms/[^/]+/messages$", request.url)
        ):
            body = request.post_data_json
            posts.append(body)
            route.fetch()
            route.abort()
            return
        route.continue_()

    page.route("**/api/network/rooms/**", lose_response)
    open_room(page)
    send_marker(page, marker)
    bar = wait_outbox_visible(page)
    check(
        "ui-lost-outbox-visible",
        "lost response leaves a visible outbox entry",
        marker in bar.inner_text(),
        {"text": bar.inner_text()[:200]},
    )
    page.screenshot(path=str(UI_DIR / "ui-01-lost-response-failed.png"), full_page=False)
    page.unroute("**/api/network/rooms/**")

    page.reload(wait_until="domcontentloaded", timeout=90000)
    page.get_by_label("消息正文").wait_for(state="visible", timeout=60000)
    wait_outbox_gone(page)
    page.get_by_text(marker).first.wait_for(state="visible", timeout=60000)
    page.wait_for_timeout(500)
    page.screenshot(path=str(UI_DIR / "ui-02-lost-response-reconciled.png"), full_page=False)
    client_id = posts[0]["clientMessageId"] if posts else ""
    count = db_count(client_id)
    check(
        "ui-lost-reconciled",
        "reload reconciles send-status without a duplicate POST",
        len(posts) == 1 and count == 1,
        {"posts": len(posts), "dbCount": count, "clientMessageId": client_id},
    )

    # --- 2. 503 failure survives reload, outbox retry -----------------------
    marker2 = f"m6-30 UI 失败重试 {int(time.time() * 1000)}"
    posts2: list[dict] = []
    failed_once = {"value": False}

    def fail_once(route):
        request = route.request
        if (
            request.method == "POST"
            and re.search(r"/api/network/rooms/[^/]+/messages$", request.url)
        ):
            posts2.append(request.post_data_json)
            if not failed_once["value"]:
                failed_once["value"] = True
                route.fulfill(
                    status=503,
                    content_type="application/json",
                    body=json.dumps({"error": {"code": "UNAVAILABLE", "message": "down"}}),
                )
                return
        route.continue_()

    page.route("**/api/network/rooms/**", fail_once)
    send_marker(page, marker2)
    bar2 = wait_outbox_visible(page)
    page.screenshot(path=str(UI_DIR / "ui-03-retry-failed.png"), full_page=False)

    page.reload(wait_until="domcontentloaded", timeout=90000)
    page.get_by_label("消息正文").wait_for(state="visible", timeout=60000)
    bar3 = wait_outbox_visible(page)
    check(
        "ui-retry-persisted",
        "failed outbox survives reload with its body",
        marker2 in bar3.inner_text(),
        {"text": bar3.inner_text()[:200]},
    )
    bar3.get_by_role("button", name=re.compile("^重试发送")).click()
    wait_outbox_gone(page)
    page.get_by_text(marker2).first.wait_for(state="visible", timeout=60000)
    page.wait_for_timeout(500)
    page.screenshot(path=str(UI_DIR / "ui-04-retry-sent.png"), full_page=False)
    page.unroute("**/api/network/rooms/**")
    client_id2 = posts2[0]["clientMessageId"] if posts2 else ""
    count2 = db_count(client_id2)
    same_ids = (
        len(posts2) == 2
        and posts2[0].get("clientMessageId") == posts2[1].get("clientMessageId")
        and posts2[0].get("requestId") == posts2[1].get("requestId")
    )
    check(
        "ui-retry-idempotent",
        "outbox retry reuses ids and commits exactly one message",
        same_ids and count2 == 1,
        {
            "posts": len(posts2),
            "sameIds": same_ids,
            "dbCount": count2,
            "clientMessageId": client_id2,
        },
    )

    browser.close()

evidence = {
    "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    "roomId": ROOM_ID,
    "results": results,
}
(EVIDENCE / "ui-acceptance.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2))
print(json.dumps({"ok": all(row["ok"] for row in results), "results": results}, ensure_ascii=False, indent=2))
raise SystemExit(0 if all(row["ok"] for row in results) else 1)
