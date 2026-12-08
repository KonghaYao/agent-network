#!/usr/bin/env python3
"""m6-27 real-browser acceptance for the "@ picker" frequent-mention section.

Runs on the operator Mac against the public M6 app. Passwords are read from the
target host's 0600 env file and never written to evidence. Messages are sent
only to a fresh, dedicated acceptance group; existing group rooms are untouched.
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
EVIDENCE = ROOT / "evidence" / "m6" / "m6-27-mention-suggestions"
UI_DIR = EVIDENCE / "ui"
UI_DIR.mkdir(parents=True, exist_ok=True)

APP = "https://tmp-1.peri-code.dev"
AUTH = "https://auth.peri-code.dev"

SEED = json.loads(
    subprocess.check_output(
        ["ssh", "webots", "cat /opt/webots-next-m6/m6-seed.json"], text=True
    )
)
JIA_ID = SEED["humans"]["jia"]["local_id"]
YI_ID = SEED["humans"]["yi"]["local_id"]
VIEWER_ID = SEED["humans"]["viewer"]["local_id"]
AGENT_A_ID = SEED["agents"]["A"]["agent_id"]
AGENT_B_ID = SEED["agents"]["B"]["agent_id"]

JIA_PASSWORD = subprocess.check_output(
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


def login(context) -> "Page":
    page = context.new_page()
    page.goto(APP + "/", wait_until="networkidle", timeout=90000)
    if not page.url.startswith(AUTH):
        page.get_by_text("使用 Logto 登录").click()
        page.wait_for_load_state("networkidle", timeout=90000)
    page.locator("input[name=identifier]").fill("m6_jia")
    page.locator("input[name=password]").fill(JIA_PASSWORD)
    page.get_by_role("button", name="登录").click()
    for _ in range(90):
        if page.url.startswith(APP) and not page.url.startswith(AUTH):
            break
        page.wait_for_timeout(1000)
    else:
        raise RuntimeError(f"login did not return to the app: {page.url}")
    page.wait_for_load_state("domcontentloaded")
    page.wait_for_timeout(2000)
    return page


def shot(page, name: str) -> str:
    path = UI_DIR / f"{name}.png"
    page.screenshot(path=str(path), full_page=True)
    return str(path)


def api(page, method: str, path: str, body=None):
    return page.evaluate(
        """async ({ method, path, body }) => {
          const cookie = document.cookie
            .split('; ')
            .find((item) => item.startsWith('webots_csrf='));
          const headers = {};
          if (cookie !== undefined) {
            headers['x-csrf-token'] = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
          }
          if (body !== null) headers['content-type'] = 'application/json';
          const response = await fetch('/api' + path, {
            method,
            headers,
            body: body === null ? undefined : JSON.stringify(body),
          });
          const text = await response.text();
          let json = null;
          try { json = text.length === 0 ? null : JSON.parse(text); } catch {}
          return { status: response.status, json, text: text.slice(0, 300) };
        }""",
        {"method": method, "path": path, "body": body},
    )


def must(label: str, response):
    if response["status"] < 200 or response["status"] >= 300:
        raise RuntimeError(f"{label} failed: {response['status']} {response['text']}")
    return response["json"]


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
    jia = login(context)

    stamp = str(int(time.time() * 1000))
    created = must(
        "create acceptance group",
        api(
            jia,
            "POST",
            "/network/rooms/group",
            {
                "title": f"m6-27 常 @ 验收 {stamp}",
                "memberUserIds": [YI_ID, VIEWER_ID, AGENT_A_ID, AGENT_B_ID],
            },
        ),
    )
    room_id = created["room"]["id"]
    members = {member["userId"]: member for member in created["room"]["members"]}
    agent_a_name = members[AGENT_A_ID]["displayName"]
    agent_b_name = members[AGENT_B_ID]["displayName"]
    yi_name = members[YI_ID]["displayName"]
    viewer_name = members[VIEWER_ID]["displayName"]

    def send(client_message_id: str, body: str, target_user_id: str):
        return must(
            f"send {client_message_id}",
            api(
                jia,
                "POST",
                f"/network/rooms/{room_id}/messages",
                {
                    "clientMessageId": f"m6-27-{stamp}-{client_message_id}",
                    "body": body,
                    "targets": [{"userId": target_user_id, "mention": True}],
                },
            ),
        )

    send("a1", f"@{agent_a_name} 第一轮提醒", AGENT_A_ID)
    send("a2", f"@{agent_a_name} 第二轮提醒", AGENT_A_ID)
    send("b1", f"@{agent_b_name} 提醒一次", AGENT_B_ID)
    send("y1", f"@{yi_name} 提醒一次", YI_ID)

    suggestions = must(
        "mention suggestions",
        api(jia, "GET", f"/network/rooms/{room_id}/mention-suggestions?limit=5"),
    )["suggestions"]
    check(
        "API-order",
        "frequent mentions rank by count then latest mention",
        [item["userId"] for item in suggestions] == [AGENT_A_ID, YI_ID, AGENT_B_ID]
        and [item["count"] for item in suggestions] == [2, 1, 1],
        {
            "roomId": room_id,
            "suggestions": [
                {
                    "userId": item["userId"],
                    "displayName": item["displayName"],
                    "kind": item["kind"],
                    "count": item["count"],
                    "lastMentionedAt": item["lastMentionedAt"],
                }
                for item in suggestions
            ],
        },
    )

    jia.goto(f"{APP}/messages/{room_id}", wait_until="domcontentloaded", timeout=60000)
    textarea = jia.locator("#composer-body")
    textarea.wait_for(timeout=30000)
    jia.get_by_role("button", name="提醒成员").click()
    section = jia.get_by_test_id("mention-suggestions-section")
    section.wait_for(timeout=15000)
    rows = jia.locator('[data-testid^="mention-suggestion-"]')
    row_texts = [rows.nth(index).inner_text() for index in range(rows.count())]
    listbox = jia.get_by_role("listbox")
    all_option_texts = [
        listbox.get_by_role("option").nth(index).inner_text()
        for index in range(listbox.get_by_role("option").count())
    ]
    check(
        "UI-section",
        "@ picker shows the frequent section above all members",
        section.inner_text() == "常 @ 的人"
        and len(row_texts) == 3
        and agent_a_name in row_texts[0]
        and "@过 2 次" in row_texts[0]
        and yi_name in row_texts[1]
        and jia.get_by_test_id("mention-others-section").inner_text() == "全部成员"
        and len(all_option_texts) == 4
        and any(viewer_name in text for text in all_option_texts)
        and not any(viewer_name in text for text in row_texts),
        {
            "rows": row_texts,
            "allOptions": all_option_texts,
            "screenshot": shot(jia, "ui-01-frequent-section"),
        },
    )

    jia.locator(f'[data-testid="mention-suggestion-{AGENT_A_ID}"]').click()
    textarea.wait_for(timeout=10000)
    value = textarea.input_value()
    check(
        "UI-click",
        "clicking a frequent Agent pre-fills @name and grants mention + invoke",
        f"@{agent_a_name}" in value
        and jia.get_by_text(f"提醒 {agent_a_name}", exact=True).count() == 1
        and jia.get_by_text(f"派活 {agent_a_name}", exact=True).count() == 1
        and jia.get_by_role("button", name="发送并派活").count() == 1,
        {
            "textarea": value,
            "screenshot": shot(jia, "ui-02-click-frequent-agent"),
        },
    )

    jia.keyboard.press("Escape")
    jia.get_by_role("button", name="提醒成员").click()
    section.wait_for(timeout=15000)
    jia.set_viewport_size({"width": 390, "height": 844})
    jia.wait_for_timeout(400)
    no_overflow = jia.evaluate(
        "document.documentElement.scrollWidth <= window.innerWidth"
    )
    check(
        "UI-mobile",
        "the picker fits a narrow mobile viewport without horizontal overflow",
        bool(no_overflow),
        {
            "viewport": "390x844",
            "scrollWidth": jia.evaluate("document.documentElement.scrollWidth"),
            "screenshot": shot(jia, "ui-03-mobile-picker"),
        },
    )

    browser.close()

(EVIDENCE / "acceptance.json").write_text(
    json.dumps(
        {
            "room_id": room_id,
            "suggestions": suggestions,
            "results": results,
            "ok": all(row["ok"] for row in results),
        },
        ensure_ascii=False,
        indent=2,
    )
    + "\n"
)
if not all(row["ok"] for row in results):
    raise SystemExit(1)
