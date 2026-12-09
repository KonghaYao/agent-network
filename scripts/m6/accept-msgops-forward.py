#!/usr/bin/env python3
"""m6-32 forward send acceptance: UI dialog -> direct Agent room.

The target is the existing direct room with Worker B, never a group. The
forwarded message is text-only (`invoke: []`) and the source quote is the
m6-32 direct fixture. Secrets are read from the 0600 env file and not printed.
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
SOURCE_ROOM = "124366c4-9fa4-4747-acb4-bf0f466f39f5"
TARGET_ROOM = "ba25c7d4-c346-498c-adc3-ddef2c84b15c"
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
    print(json.dumps(row, ensure_ascii=False), flush=True)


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


def api(page: Page, path: str):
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


def main() -> None:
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
        jia = login(context, "m6_jia", password("M6_HUMAN_M6_JIA_PASSWORD"))

        history = api(jia, f"/network/rooms/{SOURCE_ROOM}/messages?limit=50")
        messages = (history.get("json") or {}).get("messages", [])
        source = next(
            (
                message
                for message in reversed(messages)
                if not message["tombstone"]
                and message.get("replyToMessageId") is not None
                and message["body"].startswith("m6-32 UI 引用回复")
            ),
            None,
        )
        if source is None:
            raise RuntimeError("m6-32 quote fixture not found in the direct room")

        jia.goto(f"{APP}/messages/{SOURCE_ROOM}", wait_until="domcontentloaded", timeout=60000)
        jia.locator("#composer-body").wait_for(timeout=30000)
        row = jia.locator(f'[data-message-id="{source["id"]}"]')
        row.wait_for(timeout=30000)
        jia.get_by_test_id(f"message-menu-{source['id']}").click()
        jia.get_by_test_id("message-action-forward").click()
        dialog = jia.get_by_test_id("forward-dialog")
        dialog.wait_for(timeout=15000)
        jia.wait_for_timeout(700)
        jia.screenshot(path=str(UI_DIR / "ui-03-forward-dialog.png"))

        option = jia.get_by_test_id(f"forward-room-{TARGET_ROOM}")
        option.wait_for(timeout=15000)
        option.click()
        note = f"m6-32 UI 转发已发送 {STAMP}"
        jia.get_by_test_id("forward-note").fill(note)
        jia.get_by_test_id("forward-submit").click()
        jia.get_by_text(f"已转发到", exact=False).wait_for(timeout=20000)

        forwarded = None
        for _ in range(30):
            target_history = api(jia, f"/network/rooms/{TARGET_ROOM}/messages?limit=50")
            forwarded = next(
                (
                    message
                    for message in (target_history.get("json") or {}).get("messages", [])
                    if note in message["body"]
                ),
                None,
            )
            if forwarded is not None:
                break
            jia.wait_for_timeout(500)
        check("forward-sent", "forward dialog sends to the selected direct room", forwarded is not None, {"messageId": (forwarded or {}).get("id")})
        if forwarded is not None:
            body = forwarded["body"]
            check(
                "forward-shape",
                "forwarded body includes note, sender header and safe quote summary",
                note in body
                and "【转发消息】" in body
                and "> 引用 " in body
                and "附件未转发" not in body,
                {"body": body},
            )
            check(
                "forward-no-attachment",
                "forwarded message has no attachments or dispatch targets",
                forwarded.get("attachments") == [] and forwarded.get("targets") == [],
                {
                    "attachments": forwarded.get("attachments"),
                    "targets": forwarded.get("targets"),
                },
            )
        jia.screenshot(path=str(UI_DIR / "ui-09-forward-sent.png"))
        browser.close()

    failed = [row for row in results if not row["ok"]]
    summary = {
        "app": APP,
        "sourceRoom": SOURCE_ROOM,
        "targetRoom": TARGET_ROOM,
        "stamp": STAMP,
        "total": len(results),
        "passed": len(results) - len(failed),
        "failed": len(failed),
        "results": results,
    }
    (EVIDENCE / "forward-acceptance.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n"
    )
    print(f"\n{summary['passed']}/{summary['total']} forward checks passed", flush=True)
    if failed:
        raise SystemExit(1)


main()
