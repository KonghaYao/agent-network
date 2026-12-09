#!/usr/bin/env python3
"""m6-32 UI acceptance for message actions and the V1-aligned quote card.

Uses the dedicated direct room between m6_jia and m6_yi. It never sends to a
group: the only persisted messages are two direct quote fixtures, one recalled
fill-in message, and no forwarded message. Passwords are read from the target
host's 0600 env file and are never printed.
"""
from __future__ import annotations

import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "evidence" / "m6" / "m6-32-msgops"
UI_DIR = EVIDENCE / "ui"
UI_DIR.mkdir(parents=True, exist_ok=True)

APP = "https://tmp-1.peri-code.dev"
AUTH = "https://auth.peri-code.dev"
KNOWN_DIRECT_ROOM = "124366c4-9fa4-4747-acb4-bf0f466f39f5"
STAMP = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")

results: list[dict] = []


def password(variable: str) -> str:
    script = (
        "import re;"
        f"print(re.search(r'^{variable}=(.*)',"
        "open('/opt/webots-next-m6/logto-humans.env').read(),re.M).group(1).strip())"
    )
    return subprocess.check_output(["ssh", "webots", f'python3 -c "{script}"'], text=True).strip()


def check(identifier: str, name: str, ok: bool, detail: dict | None = None) -> None:
    row = {"id": identifier, "name": name, "ok": bool(ok), "detail": detail or {}}
    results.append(row)
    print(json.dumps(row, ensure_ascii=False))


def login(context, username: str, secret: str) -> Page:
    page = context.new_page()
    page.goto(APP + "/", wait_until="networkidle", timeout=90000)
    if not page.url.startswith(AUTH):
        page.get_by_text("使用 Logto 登录").click()
        page.wait_for_load_state("networkidle", timeout=90000)
    page.locator("input[name=identifier]").fill(username)
    page.locator("input[name=password]").fill(secret)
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


def api(page: Page, path: str, method: str = "GET", payload=None):
    return page.evaluate(
        """async ({ path, method, payload }) => {
          const match = document.cookie.match(/(?:^|; )webots_csrf=([^;]+)/);
          const headers = { 'content-type': 'application/json' };
          if (match) headers['x-csrf-token'] = decodeURIComponent(match[1]);
          const response = await fetch('/api' + path, {
            method,
            headers,
            ...(payload === null || payload === undefined
              ? {}
              : { body: JSON.stringify(payload) }),
          });
          const text = await response.text();
          let json = null;
          try { json = text.length === 0 ? null : JSON.parse(text); } catch {}
          return { status: response.status, json, text: text.slice(0, 300) };
        }""",
        {"path": path, "method": method, "payload": payload},
    )


def open_room(page: Page, room_id: str):
    page.goto(f"{APP}/messages/{room_id}", wait_until="domcontentloaded", timeout=60000)
    page.locator("#composer-body").wait_for(timeout=30000)


def row_locator(page: Page, message_id: str):
    return page.locator(f'[data-message-id="{message_id}"]')


def open_menu(page: Page, message_id: str):
    row = row_locator(page, message_id)
    row.wait_for(timeout=30000)
    page.get_by_test_id(f"message-menu-{message_id}").click()
    page.get_by_role("menu").wait_for(timeout=10000)
    return row


def wait_for_api_message(page: Page, room_id: str, body: str, attempts: int = 60):
    for _ in range(attempts):
        page_data = api(page, f"/network/rooms/{room_id}/messages?limit=50")
        for message in (page_data.get("json") or {}).get("messages", []):
            if message.get("body") == body:
                return message
        page.wait_for_timeout(500)
    return None


def find_direct_room(jia: Page) -> tuple[str, dict]:
    rooms = api(jia, "/network/rooms?limit=50")
    candidates = [
        room for room in (rooms.get("json") or {}).get("rooms", []) if room["kind"] == "direct"
    ]
    ordered = sorted(candidates, key=lambda room: room["id"] != KNOWN_DIRECT_ROOM)
    for room in ordered:
        detail = api(jia, f"/network/rooms/{room['id']}")
        body = detail.get("json") or {}
        members = (body.get("room") or {}).get("members", [])
        if any(member["displayName"] == "乙" for member in members):
            return room["id"], body["room"]
    raise RuntimeError("m6_jia / m6_yi direct room not found")


def main() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            executable_path=CHROME,
            args=["--no-proxy-server"],
        )
        jia_context = browser.new_context(
            ignore_https_errors=True,
            viewport={"width": 1440, "height": 960},
            locale="zh-CN",
            permissions=["clipboard-read", "clipboard-write"],
        )
        jia = login(jia_context, "m6_jia", password("M6_HUMAN_M6_JIA_PASSWORD"))
        room_id, room = find_direct_room(jia)
        yi_member = next(member for member in room["members"] if member["displayName"] == "乙")
        check("room", "using the m6_jia / m6_yi direct room", True, {"roomId": room_id})

        parent_body = f"m6-32 UI 引用父消息 {STAMP}"
        reply_body = f"m6-32 UI 引用回复 {STAMP}"
        parent = api(
            jia,
            f"/network/rooms/{room_id}/messages",
            "POST",
            {
                "clientMessageId": f"m6-32-ui-parent-{STAMP}"[:128],
                "body": parent_body,
                "bodyFormat": "text",
            },
        )
        parent_id = ((parent.get("json") or {}).get("message") or {}).get("id")
        check(
            "fixture-parent",
            "direct parent message committed",
            parent["status"] in (200, 201),
            {"id": parent_id, "status": parent["status"]},
        )

        yi_context = browser.new_context(
            ignore_https_errors=True,
            viewport={"width": 1440, "height": 960},
            locale="zh-CN",
        )
        yi = login(yi_context, "m6_yi", password("M6_HUMAN_M6_YI_PASSWORD"))
        reply = api(
            yi,
            f"/network/rooms/{room_id}/messages",
            "POST",
            {
                "clientMessageId": f"m6-32-ui-reply-{STAMP}"[:128],
                "body": reply_body,
                "bodyFormat": "text",
                "replyToMessageId": parent_id,
            },
        )
        reply_id = ((reply.get("json") or {}).get("message") or {}).get("id")
        check(
            "fixture-reply",
            "direct reply committed",
            reply["status"] in (200, 201),
            {"id": reply_id, "status": reply["status"]},
        )

        open_room(jia, room_id)
        reply_row = row_locator(jia, reply_id)
        reply_row.wait_for(timeout=30000)
        quote = reply_row.get_by_test_id("reply-quote")
        quote.wait_for(timeout=15000)
        quote_text = quote.inner_text()
        check(
            "quote-own-label",
            "a reply to the viewer’s own message renders 我：preview",
            quote_text.startswith("我：") and parent_body in quote_text,
            {"text": quote_text},
        )
        outside_bubble = jia.evaluate(
            """() => {
              const quote = document.querySelector('[data-testid="reply-quote"]');
              return quote !== null && quote.closest('[data-testid="message-bubble"]') === null;
            }"""
        )
        check("quote-outside-bubble", "quote card is rendered outside the bubble", outside_bubble)
        jia.screenshot(path=str(UI_DIR / "ui-01-quote-desktop.png"))

        jia.get_by_test_id(f"message-menu-{reply_id}").click()
        jia.get_by_role("menu").wait_for(timeout=10000)
        menu_items = [
            jia.get_by_test_id("message-action-reply").count(),
            jia.get_by_test_id("message-action-copy").count(),
            jia.get_by_test_id("message-action-forward").count(),
        ]
        jia.screenshot(path=str(UI_DIR / "ui-02-menu-desktop.png"))
        check("menu-always", "ordinary message menu has reply/copy/forward", all(menu_items), {"items": menu_items})
        jia.get_by_test_id("message-action-copy").click()
        jia.get_by_text("已复制").wait_for(timeout=10000)
        copied = jia.evaluate("() => navigator.clipboard.readText()")
        check("copy-clipboard", "copy writes the authoritative body to clipboard", copied == reply_body, {"copied": copied})
        jia.keyboard.press("Escape")

        reply_row.click(button="right")
        jia.get_by_role("menu").wait_for(timeout=10000)
        check("context-menu", "right click opens the same action menu", jia.get_by_test_id("message-action-copy").count() == 1)
        jia.keyboard.press("Escape")

        jia.get_by_test_id(f"message-menu-{reply_id}").click()
        jia.get_by_test_id("message-action-forward").click()
        forward = jia.get_by_test_id("forward-dialog")
        forward.wait_for(timeout=15000)
        options = forward.get_by_role("option").count()
        check("forward-dialog", "forward dialog lists target conversations", options > 0, {"options": options})
        jia.get_by_test_id("forward-note").fill("m6-32 UI 转发说明（不发送）")
        jia.screenshot(path=str(UI_DIR / "ui-03-forward-dialog.png"))
        forward.get_by_role("button", name="取消").click()
        forward.wait_for(state="detached", timeout=10000)

        recall_body = f"m6-32 UI 撤回原文 {STAMP}"
        composer = jia.locator("#composer-body")
        composer.fill(recall_body)
        composer.press("Enter")
        recall_message = wait_for_api_message(jia, room_id, recall_body)
        check("recall-fixture", "direct message sent from the composer", recall_message is not None, {"id": (recall_message or {}).get("id")})
        recall_id = (recall_message or {}).get("id")
        if recall_id is not None:
            open_menu(jia, recall_id)
            jia.get_by_role("menuitem", name="撤回").click()
            jia.get_by_test_id("recall-confirm").click()
            row_locator(jia, recall_id).get_by_test_id("message-tombstone").wait_for(timeout=15000)
            open_menu(jia, recall_id)
            jia.get_by_test_id("message-action-reedit").click()
            restored = composer.input_value()
            check("reedit", "recalled body with a local cache is restored into the composer", restored == recall_body, {"value": restored})
            jia.screenshot(path=str(UI_DIR / "ui-04-reedit.png"))
            composer.fill("")
            composer.press("Backspace")

        draft_body = f"m6-32 UI 草稿 {STAMP}"
        composer.fill(draft_body)
        jia.wait_for_timeout(500)
        jia.reload(wait_until="domcontentloaded")
        composer = jia.locator("#composer-body")
        composer.wait_for(timeout=30000)
        for _ in range(30):
            if composer.input_value() == draft_body:
                break
            jia.wait_for_timeout(300)
        restored_draft = composer.input_value()
        check("draft-refresh", "draft survives a page reload", restored_draft == draft_body, {"value": restored_draft})
        jia.screenshot(path=str(UI_DIR / "ui-05-draft-restored.png"))
        composer.fill("")
        composer.press("Backspace")

        quote.click()
        jia.wait_for_timeout(1200)
        jump_error = jia.get_by_text("未找到目标消息，可能已超出可读历史").count()
        check("quote-jump", "clicking a loaded quote does not report a missing target", jump_error == 0)

        mobile_context = browser.new_context(
            ignore_https_errors=True,
            viewport={"width": 390, "height": 844},
            locale="zh-CN",
            is_mobile=True,
        )
        mobile = login(mobile_context, "m6_jia", password("M6_HUMAN_M6_JIA_PASSWORD"))
        open_room(mobile, room_id)
        mobile_quote = row_locator(mobile, reply_id).get_by_test_id("reply-quote")
        mobile_quote.wait_for(timeout=30000)
        no_overflow = mobile.evaluate(
            """() => {
              const scroller = document.querySelector('[role="log"]');
              return document.documentElement.scrollWidth <= window.innerWidth + 1 &&
                (scroller === null || scroller.scrollWidth <= scroller.clientWidth + 1);
            }"""
        )
        check("mobile-overflow", "quote card does not overflow the mobile viewport", no_overflow)
        mobile.screenshot(path=str(UI_DIR / "ui-06-quote-mobile.png"))
        mobile.get_by_test_id(f"message-menu-{reply_id}").click()
        mobile.get_by_role("menu").wait_for(timeout=10000)
        check("mobile-menu", "mobile action menu opens", mobile.get_by_test_id("message-action-copy").count() == 1)
        mobile.screenshot(path=str(UI_DIR / "ui-07-menu-mobile.png"))

        open_room(yi, room_id)
        yi_quote = row_locator(yi, reply_id).get_by_test_id("reply-quote")
        yi_quote.wait_for(timeout=30000)
        yi_text = yi_quote.inner_text()
        check("yi-quote", "m6_yi sees the quoted parent with the sender label", yi_text.startswith("甲：") and parent_body in yi_text, {"text": yi_text})
        yi.get_by_test_id(f"message-menu-{reply_id}").click()
        yi.get_by_role("menu").wait_for(timeout=10000)
        check("yi-menu", "m6_yi can open copy/forward on the reply", yi.get_by_test_id("message-action-forward").count() == 1)
        yi.screenshot(path=str(UI_DIR / "ui-08-quote-yi.png"))

        browser.close()

    failed = [row for row in results if not row["ok"]]
    summary = {
        "app": APP,
        "room": room_id,
        "stamp": STAMP,
        "total": len(results),
        "passed": len(results) - len(failed),
        "failed": len(failed),
        "results": results,
    }
    (EVIDENCE / "ui-acceptance.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n"
    )
    print(f"\n{summary['passed']}/{summary['total']} UI checks passed")
    if failed:
        raise SystemExit(1)


main()
