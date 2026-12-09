#!/usr/bin/env python3
"""m6-28 UI acceptance: frequent mention rows show names only.

Read-only: logs in as m6_jia, reuses an existing m6-27 acceptance room, opens
the picker and takes screenshots. No messages are sent.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

from playwright.sync_api import sync_playwright

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "evidence" / "m6" / "m6-28-mention-compact"
UI_DIR = EVIDENCE / "ui"
UI_DIR.mkdir(parents=True, exist_ok=True)

APP = "https://tmp-1.peri-code.dev"
AUTH = "https://auth.peri-code.dev"

PASSWORD = subprocess.check_output(
    [
        "ssh",
        "webots",
        "python3 -c \"import re;print(re.search(r'M6_HUMAN_M6_JIA_PASSWORD=(.*)',open('/opt/webots-next-m6/logto-humans.env').read()).group(1).strip())\"",
    ],
    text=True,
).strip()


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
    page.wait_for_timeout(2000)
    return page


def api(page, path: str):
    return page.evaluate(
        """async ({ path }) => {
          const response = await fetch('/api' + path);
          const text = await response.text();
          let json = null;
          try { json = text.length === 0 ? null : JSON.parse(text); } catch {}
          return { status: response.status, json, text: text.slice(0, 300) };
        }""",
        {"path": path},
    )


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

    rooms_response = api(jia, "/network/rooms?limit=50")
    if rooms_response["status"] != 200:
        raise RuntimeError(f"rooms failed: {rooms_response['status']} {rooms_response['text']}")
    rooms = rooms_response["json"]["rooms"]
    room = next(
        (item for item in rooms if str(item.get("title") or "").startswith("m6-27 常 @ 验收")),
        None,
    )
    if room is None:
        raise RuntimeError("no existing m6-27 acceptance room found")

    suggestions_response = api(
        jia, f"/network/rooms/{room['id']}/mention-suggestions?limit=5"
    )
    if suggestions_response["status"] != 200:
        raise RuntimeError(
            f"suggestions failed: {suggestions_response['status']} {suggestions_response['text']}"
        )
    suggestions = suggestions_response["json"]["suggestions"]
    if len(suggestions) == 0:
        raise RuntimeError("existing room has no frequent mention suggestions")

    jia.goto(f"{APP}/messages/{room['id']}", wait_until="domcontentloaded", timeout=60000)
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

    frequent_clean = all(
        "@过" not in text
        and "次" not in text
        and "Agent" not in text
        and "人类" not in text
        for text in row_texts
    )
    frequent_named = all(
        suggestion["displayName"] in text
        for suggestion, text in zip(suggestions, row_texts, strict=False)
    )
    all_keep_kind = any(
        "人类" in text or "Agent" in text for text in all_option_texts[len(row_texts) :]
    )

    jia.screenshot(path=str(UI_DIR / "ui-01-desktop.png"), full_page=True)

    jia.keyboard.press("Escape")
    jia.get_by_role("button", name="提醒成员").click()
    section.wait_for(timeout=15000)
    jia.set_viewport_size({"width": 390, "height": 844})
    jia.wait_for_timeout(400)
    no_overflow = jia.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    jia.screenshot(path=str(UI_DIR / "ui-02-mobile-390.png"), full_page=True)

    result = {
        "room_id": room["id"],
        "room_title": room.get("title"),
        "suggestions": [
            {
                "displayName": item["displayName"],
                "kind": item["kind"],
                "count": item["count"],
            }
            for item in suggestions
        ],
        "frequentRows": row_texts,
        "allOptionRows": all_option_texts,
        "checks": {
            "frequentRowsNameOnly": frequent_clean,
            "frequentRowsMatchSuggestions": frequent_named,
            "allMembersKeepKind": all_keep_kind,
            "mobileNoOverflow": no_overflow,
        },
        "screenshots": {
            "desktop": str(UI_DIR / "ui-01-desktop.png"),
            "mobile": str(UI_DIR / "ui-02-mobile-390.png"),
        },
        "ok": frequent_clean and frequent_named and all_keep_kind and bool(no_overflow),
    }
    (EVIDENCE / "acceptance.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    browser.close()

if not result["ok"]:
    raise SystemExit(1)
