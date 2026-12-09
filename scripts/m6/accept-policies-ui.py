#!/usr/bin/env python3
"""m6-29 UI acceptance: group announcement and policy/announcement governance.

Logs in as the real m6_jia account, opens an acceptance group room, writes a
temporary announcement through the BFF, captures the announcement bar and the
governance policy/announcement tabs, then restores the original announcement.
No group message is sent.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

from playwright.sync_api import sync_playwright

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "evidence" / "m6" / "m6-29-policies"
UI_DIR = EVIDENCE / "ui"
UI_DIR.mkdir(parents=True, exist_ok=True)

APP = "https://tmp-1.peri-code.dev"
AUTH = "https://auth.peri-code.dev"
ROOM_ID = "ae6cd7dc-d346-480c-ac0a-03f1e2324576"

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


def api(page, method: str, path: str, body=None):
    return page.evaluate(
        """async ({ method, path, body }) => {
          const match = document.cookie.match(/(?:^|; )webots_csrf=([^;]+)/);
          const response = await fetch('/api' + path, {
            method,
            headers: {
              accept: 'application/json',
              'content-type': 'application/json',
              ...(match ? { 'x-csrf-token': decodeURIComponent(match[1]) } : {}),
            },
            ...(body === undefined || body === null ? {} : { body: JSON.stringify(body) }),
          });
          const text = await response.text();
          let json = null;
          try { json = text.length === 0 ? null : JSON.parse(text); } catch {}
          return { status: response.status, json, text: text.slice(0, 300) };
        }""",
        {"method": method, "path": path, "body": body},
    )


results = []


def check(name: str, ok: bool, detail: dict | None = None) -> None:
    row = {"name": name, "ok": bool(ok), "detail": detail or {}}
    results.append(row)
    print(json.dumps(row, ensure_ascii=False))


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

    detail = api(jia, "GET", f"/network/rooms/{ROOM_ID}")
    if detail["status"] != 200:
        raise RuntimeError(f"room detail failed: {detail['status']} {detail['text']}")
    room = detail["json"]["room"]
    original = room["announcement"]
    # A previous interrupted run may have left the acceptance marker in place.
    original_body = "" if original["body"].startswith("m6-29 验收公告") else original["body"]
    marker = "m6-29 验收公告：周五 18:00 发布，请提前完成自测。"
    written = None

    try:
        written = api(
            jia,
            "PATCH",
            f"/network/rooms/{ROOM_ID}/announcement",
            {
                "announcement": marker,
                "expectedAnnouncementRevision": original["revision"],
            },
        )
        check(
            "ui-announcement-write",
            written["status"] == 200
            and written["json"]["room"]["announcement"]["body"] == marker,
            {
                "status": written["status"],
                "revision": written["json"]["room"]["announcement"]["revision"],
            },
        )

        jia.goto(f"{APP}/messages/{ROOM_ID}", wait_until="domcontentloaded", timeout=90000)
        bar = jia.get_by_test_id("room-announcement")
        bar.wait_for(state="visible", timeout=60000)
        check(
            "ui-announcement-bar",
            "周五 18:00 发布" in bar.inner_text(),
            {"text": bar.inner_text()},
        )
        jia.wait_for_timeout(1000)
        jia.screenshot(path=str(UI_DIR / "ui-01-announcement-desktop.png"), full_page=False)

        jia.get_by_role("button", name="群成员与治理").click()
        dialog = jia.get_by_role("dialog")
        dialog.wait_for(state="visible", timeout=30000)
        jia.get_by_role("tab", name="公告").click()
        tab = jia.get_by_test_id("governance-announcement-tab")
        tab.wait_for(state="visible", timeout=30000)
        check(
            "ui-announcement-tab",
            "周五 18:00 发布" in tab.locator("textarea").input_value(),
            {"value": tab.locator("textarea").input_value()},
        )
        jia.screenshot(path=str(UI_DIR / "ui-02-governance-announcement.png"), full_page=False)

        jia.get_by_role("tab", name="策略").click()
        policy = jia.get_by_test_id("governance-policy-tab")
        policy.wait_for(state="visible", timeout=30000)
        selects = policy.locator("select")
        values = [selects.nth(index).input_value() for index in range(selects.count())]
        check(
            "ui-policy-tab",
            selects.count() == 6 and values[2] == "full",
            {"selects": selects.count(), "values": values},
        )
        jia.screenshot(path=str(UI_DIR / "ui-03-governance-policy.png"), full_page=False)

        mobile = browser.new_context(
            ignore_https_errors=True,
            viewport={"width": 390, "height": 844},
            locale="zh-CN",
            is_mobile=True,
        )
        try:
            mobile_page = login(mobile)
            mobile_page.goto(
                f"{APP}/messages/{ROOM_ID}",
                wait_until="domcontentloaded",
                timeout=90000,
            )
            mobile_bar = mobile_page.get_by_test_id("room-announcement")
            mobile_bar.wait_for(state="visible", timeout=60000)
            check(
                "ui-announcement-mobile",
                "周五 18:00 发布" in mobile_bar.inner_text(),
                {"text": mobile_bar.inner_text()},
            )
            mobile_page.wait_for_timeout(1000)
            mobile_page.screenshot(
                path=str(UI_DIR / "ui-04-announcement-mobile.png"),
                full_page=False,
            )
        finally:
            mobile.close()
    finally:
        current = api(jia, "GET", f"/network/rooms/{ROOM_ID}")
        revision = current["json"]["room"]["announcement"]["revision"]
        restored = api(
            jia,
            "PATCH",
            f"/network/rooms/{ROOM_ID}/announcement",
            {
                "announcement": original_body,
                "expectedAnnouncementRevision": revision,
            },
        )
        check(
            "ui-announcement-restored",
            restored["status"] == 200
            and restored["json"]["room"]["announcement"]["body"] == original_body,
            {"status": restored["status"]},
        )
        browser.close()

failed = [row for row in results if not row["ok"]]
(EVIDENCE / "ui-acceptance.json").write_text(
    json.dumps(
        {
            "room": ROOM_ID,
            "checks": results,
            "passed": len(results) - len(failed),
            "failed": len(failed),
        },
        ensure_ascii=False,
        indent=2,
    )
    + "\n",
    encoding="utf-8",
)
print(json.dumps({"passed": len(results) - len(failed), "failed": len(failed)}))
raise SystemExit(1 if failed else 0)
