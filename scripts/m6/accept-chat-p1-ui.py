#!/usr/bin/env python3
"""m6-25 chat P1 real-browser acceptance (G11/G15/G12/G18).

Runs on the operator Mac against the public M6 app. Human passwords are read
from the target host's 0600 env files and never written to evidence. The script
does not send any group message: reply prefill is verified without submitting,
and inbox reconnect uses a room invitation.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

from playwright.sync_api import sync_playwright

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "evidence" / "m6" / "m6-25-chat-p1"
UI_DIR = EVIDENCE / "ui"
UI_DIR.mkdir(parents=True, exist_ok=True)
acceptance = json.loads((EVIDENCE / "acceptance.json").read_text())

APP = "https://tmp-1.peri-code.dev"
AUTH = "https://auth.peri-code.dev"
ORG = "01j6jo4yvept"

GROUP_ROOM = acceptance["group_room"]
DIRECT_ROOM = acceptance["direct_room"]
DELIVERY_ID = acceptance["delivery_id"]
DELIVERY_MESSAGE_ID = acceptance["delivery_message_id"]
HISTORY_MESSAGE_ID = acceptance["history_message_id"]
AGENT_B_ID = "41c33119-9cc0-4f0f-a30d-76dcde1c0a02"

PASSWORDS = {}
for key in ("M6_HUMAN_M6_JIA_PASSWORD", "M6_HUMAN_M6_YI_PASSWORD"):
    value = subprocess.check_output(
        [
            "ssh",
            "webots",
            "python3 -c \"import re;print(re.search(r'%s=(.*)',open('/opt/webots-next-m6/logto-humans.env').read()).group(1).strip())\""
            % key,
        ],
        text=True,
    ).strip()
    PASSWORDS[key] = value

results = []
console_errors = []
inbox_requests = []
failed_requests = []


def check(cid, name, ok, detail=None):
    row = {"id": cid, "name": name, "ok": bool(ok), "detail": detail or {}}
    results.append(row)
    print(json.dumps(row, ensure_ascii=False), flush=True)


def attach(page):
    page.on(
        "console",
        lambda msg: console_errors.append({"type": msg.type, "text": msg.text[:300]})
        if msg.type == "error"
        else None,
    )
    page.on(
        "requestfailed",
        lambda req: failed_requests.append(
            {"url": req.url.split("?")[0], "failure": req.failure}
        ),
    )
    page.on(
        "request",
        lambda req: inbox_requests.append(req.url)
        if "/api/network/inbox" in req.url
        else None,
    )


def login(context, username, password):
    page = context.new_page()
    attach(page)
    page.goto(APP + "/", wait_until="networkidle", timeout=90000)
    if not page.url.startswith(AUTH):
        page.get_by_text("使用 Logto 登录").click()
        page.wait_for_load_state("networkidle", timeout=90000)
    page.locator("input[name=identifier]").fill(username)
    page.locator("input[name=password]").fill(password)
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


def shot(page, name):
    path = UI_DIR / f"{name}.png"
    page.screenshot(path=str(path), full_page=True)
    return str(path)


def api(page, method, path, body=None):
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


def must(label, response):
    if response["status"] < 200 or response["status"] >= 300:
        raise RuntimeError(f"{label} failed: {response['status']} {response['text']}")
    return response["json"]


with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=CHROME, args=["--no-proxy-server"])
    jia_context = browser.new_context(
        ignore_https_errors=True,
        viewport={"width": 1440, "height": 960},
        locale="zh-CN",
    )
    yi_context = browser.new_context(
        ignore_https_errors=True,
        viewport={"width": 1280, "height": 900},
        locale="zh-CN",
    )
    jia = login(jia_context, "m6_jia", PASSWORDS["M6_HUMAN_M6_JIA_PASSWORD"])
    yi = login(yi_context, "m6_yi", PASSWORDS["M6_HUMAN_M6_YI_PASSWORD"])
    jia_me = must("jia me", api(jia, "GET", "/me"))
    yi_me = must("yi me", api(yi, "GET", "/me"))
    jia_id = jia_me["user"]["id"]
    check("UI-login", "real browser login for m6_jia and m6_yi", True, {
        "jia": jia_id,
        "yi": yi_me["user"]["id"],
    })

    # G11/G15: historical message chips and the bounded quote context.
    jia.goto(
        f"{APP}/messages/{GROUP_ROOM}?message={HISTORY_MESSAGE_ID}",
        wait_until="domcontentloaded",
        timeout=60000,
    )
    row = jia.locator(f'[data-message-id="{HISTORY_MESSAGE_ID}"]')
    row.wait_for(timeout=30000)
    chip = row.locator('[data-testid="message-deliveries"]')
    chip.wait_for(timeout=15000)
    chip_text = chip.inner_text()
    check(
        "G11-UI-history-chip",
        "historical sender-only delivery chip is rendered from the message view",
        "已完成" in chip_text and "已读" not in chip_text,
        {"text": chip_text, "screenshot": shot(jia, "ui-01-history-delivery-chip")},
    )

    messages = must(
        "group messages",
        api(jia, "GET", f"/network/rooms/{GROUP_ROOM}/messages?limit=10"),
    )["messages"]
    agent_message = next(
        (message for message in messages if message["senderKind"] == "agent"), None
    )
    check("G15-agent-message", "found a real Agent message in the group", agent_message is not None,
          {"messageId": agent_message["id"] if agent_message else None})

    # Reply prefill without sending: @name and invoke chip must both appear.
    jia.goto(
        f"{APP}/messages/{GROUP_ROOM}?message={agent_message['id']}",
        wait_until="domcontentloaded",
        timeout=60000,
    )
    agent_row = jia.locator(f'[data-message-id="{agent_message["id"]}"]')
    agent_row.wait_for(timeout=30000)
    agent_name = agent_message["senderDisplayName"]
    agent_row.get_by_role("button", name=f"回复 {agent_name}").click()
    textarea = jia.locator("#composer-body")
    textarea.wait_for(timeout=10000)
    value = textarea.input_value()
    invoke_chip = jia.get_by_text(f"派活 {agent_name}", exact=True)
    check(
        "G15-UI-reply-prefill",
        "replying to an Agent prefills @name and registers invoke",
        f"@{agent_name}" in value and invoke_chip.count() > 0,
        {
            "agent": agent_name,
            "value": value,
            "screenshot": shot(jia, "ui-02-reply-agent-prefill"),
        },
    )

    # G12: cancel and retry through the real delivery chips (no new message).
    jia.goto(
        f"{APP}/messages/{DIRECT_ROOM}?message={DELIVERY_MESSAGE_ID}",
        wait_until="domcontentloaded",
        timeout=60000,
    )
    own_row = jia.locator(f'[data-message-id="{DELIVERY_MESSAGE_ID}"]')
    own_row.wait_for(timeout=30000)
    delivery_chip = own_row.locator(f'[data-testid="delivery-{DELIVERY_ID}"]')
    delivery_chip.wait_for(timeout=15000)
    before_status = delivery_chip.get_attribute("data-status")
    own_row.get_by_role("button", name=re.compile("取消给")).click()
    for _ in range(30):
        if delivery_chip.get_attribute("data-status") == "cancelled":
            break
        jia.wait_for_timeout(500)
    else:
        raise RuntimeError("delivery did not become cancelled")
    cancel_shot = shot(jia, "ui-03a-delivery-cancelled")
    own_row.get_by_role("button", name=re.compile("重试给")).click()
    for _ in range(30):
        if delivery_chip.get_attribute("data-status") == "pending":
            break
        jia.wait_for_timeout(500)
    else:
        raise RuntimeError("delivery did not return to pending")
    after_status = delivery_chip.get_attribute("data-status")
    check(
        "G12-UI-cancel-retry",
        "sender can cancel then retry the delivery from the chip",
        before_status == "pending" and after_status == "pending",
        {
            "before": before_status,
            "after": after_status,
            "cancelledScreenshot": cancel_shot,
            "screenshot": shot(jia, "ui-03b-delivery-restored-pending"),
        },
    )

    # G18: the inbox SSE reconnects after an offline window; a new invitation
    # created while disconnected must appear without waiting for the 20s poll.
    jia.goto(f"{APP}/messages/{GROUP_ROOM}", wait_until="domcontentloaded", timeout=60000)
    jia.get_by_test_id("open-inbox").click()
    jia.get_by_role("tab", name=re.compile("全部")).click()
    rows = jia.locator('li[data-testid^="inbox-event-"]')
    rows.first.wait_for(timeout=15000)
    before_count = rows.count()

    jia_context.set_offline(True)
    jia.wait_for_timeout(1200)
    stamp = str(int(__import__("time").time() * 1000))
    created = must(
        "create invitation room",
        api(yi, "POST", "/network/rooms/group", {
            "title": f"m6-25 UI inbox gap {stamp}",
            "memberUserIds": [AGENT_B_ID],
        }),
    )
    invitation = must(
        "invite jia",
        api(yi, "POST", f"/network/rooms/{created['room']['id']}/invitations", {
            "inviteeUserId": jia_id,
        }),
    )
    jia_context.set_offline(False)
    jia.evaluate("window.dispatchEvent(new Event('online'))")
    for _ in range(24):
        if rows.count() > before_count:
            break
        jia.wait_for_timeout(500)
    else:
        print(
            json.dumps(
                {
                    "inbox_debug": {
                        "before": before_count,
                        "after": rows.count(),
                        "created": created,
                        "invitation": invitation,
                        "requests": inbox_requests[-10:],
                    }
                },
                ensure_ascii=False,
            ),
            flush=True,
        )
        raise RuntimeError("inbox did not receive the invitation after reconnect")
    after_count = rows.count()
    check(
        "G18-UI-inbox-reconnect",
        "invitation created while SSE was offline appears after reconnect",
        after_count > before_count,
        {
            "before": before_count,
            "after": after_count,
            "invitationId": invitation["invitation"]["id"],
            "roomId": created["room"]["id"],
            "screenshot": shot(jia, "ui-04-inbox-reconnect"),
        },
    )

    output = {
        "run": "m6-25-chat-p1-ui",
        "generated_at": __import__("datetime").datetime.utcnow().isoformat() + "Z",
        "app": APP,
        "results": results,
        "console_errors": console_errors[-20:],
        "failed_requests": failed_requests[-20:],
        "inbox_requests": len(inbox_requests),
        "ok": all(row["ok"] for row in results),
    }
    (EVIDENCE / "ui-acceptance.json").write_text(
        json.dumps(output, ensure_ascii=False, indent=2) + "\n"
    )
    browser.close()

print(json.dumps({"ok": all(row["ok"] for row in results), "results": len(results)}))
if not all(row["ok"] for row in results):
    raise SystemExit(1)
