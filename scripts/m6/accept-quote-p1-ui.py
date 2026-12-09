#!/usr/bin/env python3
"""m6-31 Q-02 UI acceptance: deleting the auto reply `@name` revokes dispatch.

Reads the temporary group created by accept-quote-p1.mjs, replies to the Agent
message in the real web client, deletes the prefilled mention, sends, and
checks both the prefill and the committed message's delivery state. Only the
dedicated acceptance group is used. No secret is printed.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

from playwright.sync_api import sync_playwright

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "evidence" / "m6" / "m6-31-quote-p1"
UI_DIR = EVIDENCE / "ui"
UI_DIR.mkdir(parents=True, exist_ok=True)

APP = "https://tmp-1.peri-code.dev"
AUTH = "https://auth.peri-code.dev"

acceptance = json.loads((EVIDENCE / "acceptance.json").read_text())
GROUP_ID = acceptance["rooms"]["groupId"]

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


results = []


def check(identifier: str, name: str, ok: bool, detail=None):
    row = {"id": identifier, "name": name, "ok": bool(ok), "detail": detail or {}}
    results.append(row)
    print(json.dumps(row, ensure_ascii=False))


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
        jia = login(context)

        detail = api(jia, f"/network/rooms/{GROUP_ID}")
        if detail["status"] != 200:
            raise RuntimeError(f"group detail failed: {detail['status']} {detail['text']}")
        room = detail["json"]["room"]
        agent_member = next(
            (member for member in room["members"] if member["kind"] == "agent"),
            None,
        )
        if agent_member is None:
            raise RuntimeError("temporary group has no Agent member")
        agent_name = agent_member["displayName"]

        messages = api(jia, f"/network/rooms/{GROUP_ID}/messages?limit=20")
        if messages["status"] != 200:
            raise RuntimeError(f"messages failed: {messages['status']} {messages['text']}")
        agent_message = next(
            (
                message
                for message in messages["json"]["messages"]
                if message["senderKind"] == "agent" and not message["tombstone"]
            ),
            None,
        )
        if agent_message is None:
            raise RuntimeError("temporary group has no Agent message to reply to")

        jia.goto(f"{APP}/messages/{GROUP_ID}", wait_until="domcontentloaded", timeout=60000)
        jia.locator("#composer-body").wait_for(timeout=30000)
        row = jia.locator(f'[data-message-id="{agent_message["id"]}"]')
        row.wait_for(timeout=30000)
        row.hover()
        row.get_by_role("button", name=f"回复 {agent_name}").click()

        textarea = jia.locator("#composer-body")
        textarea.wait_for(timeout=15000)
        for _ in range(30):
            if textarea.input_value().startswith(f"@{agent_name}"):
                break
            jia.wait_for_timeout(200)
        prefilled = textarea.input_value()
        check(
            "Q-02-prefill",
            "replying to an Agent prefills @name",
            prefilled.startswith(f"@{agent_name}"),
            {"prefilled": prefilled},
        )
        jia.screenshot(path=str(UI_DIR / "q02-01-prefilled.png"))

        body = f"m6-31 Q-02 删除自动 @ 后不派活 {acceptance['generatedAt']}"
        textarea.fill(body)
        check(
            "Q-02-deleted",
            "deleting the token removes the dispatch chip from the composer",
            jia.get_by_role("button", name=f"移除派活 {agent_name}").count() == 0,
            {"body": body},
        )
        jia.screenshot(path=str(UI_DIR / "q02-02-token-deleted.png"))
        textarea.press("Enter")

        committed = None
        for _ in range(60):
            page = api(jia, f"/network/rooms/{GROUP_ID}/messages?limit=20")
            committed = next(
                (
                    message
                    for message in (page.get("json") or {}).get("messages", [])
                    if message["body"] == body
                ),
                None,
            )
            if committed is not None:
                break
            jia.wait_for_timeout(500)
        check(
            "Q-02-committed",
            "the message without @name is committed",
            committed is not None,
            {"messageId": committed["id"] if committed else None},
        )
        if committed is not None:
            states = committed.get("deliveryStates")
            targets = committed.get("targets") or []
            check(
                "Q-02-no-dispatch",
                "no target and no delivery for the deleted mention",
                len(targets) == 0 and (states is None or states.get("total") == 0),
                {"targets": targets, "deliveryStates": states},
            )
            jia.screenshot(path=str(UI_DIR / "q02-03-sent-no-dispatch.png"))

        browser.close()


main()
failed = [row for row in results if not row["ok"]]
summary = {
    "app": APP,
    "group": GROUP_ID,
    "total": len(results),
    "passed": len(results) - len(failed),
    "failed": len(failed),
    "results": results,
}
(UI_DIR.parent / "ui-acceptance.json").write_text(
    json.dumps(summary, ensure_ascii=False, indent=2) + "\n"
)
print(f"\n{summary['passed']}/{summary['total']} UI checks passed")
if failed:
    raise SystemExit(1)
