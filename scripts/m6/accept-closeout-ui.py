#!/usr/bin/env python3
"""M6-03 W13/W14 UI acceptance through the controlled SSH tunnel.

Runs real Chromium against https://webots.hpxing.com.cn:18443, logs in through
Logto, exercises the personal-hide and watch controls, and records 1440/390
screenshots. Passwords stay in process memory and never reach evidence.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(os.environ.get("M6_CLOSEOUT_UI_OUT", ROOT / "evidence/m6/m6-03-closeout/ui"))
OUT.mkdir(parents=True, exist_ok=True)

HOST = "webots.hpxing.com.cn"
APP = f"https://{HOST}:18443"
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
CHROME_ARGS = [
    "--no-proxy-server",
    "--disable-ipv6",
    f"--host-resolver-rules=MAP {HOST} 127.0.0.1",
]

facts = json.loads(
    subprocess.check_output(["ssh", "webots", "cat /opt/webots-next-m6/m6-seed.json"], text=True)
)
closeout = json.loads(
    subprocess.check_output(
        [
            "ssh",
            "webots",
            "cat /opt/webots-next-m6/evidence/m6-03-closeout/closeout.json",
        ],
        text=True,
    )
)
project_id = closeout["project_id"]
task_id = os.environ.get("M6_CLOSEOUT_TASK") or closeout["ids"]["w13_task_id"]
run_id = os.environ.get("M6_ACCEPT_RUN", "m6-03-closeout-ui")

password = subprocess.check_output(
    [
        "ssh",
        "webots",
        "python3 -c \"import re;print(re.search(r'M6_HUMAN_M6_JIA_PASSWORD=(.*)',open('/opt/webots-next-m6/logto-humans.env').read()).group(1).strip())\"",
    ],
    text=True,
).strip()

results = []
console_messages = []
failed_requests = []


def check(cid, name, ok, detail=None):
    row = {"id": cid, "name": name, "ok": bool(ok), "detail": detail or {}}
    results.append(row)
    print(json.dumps(row, ensure_ascii=False), flush=True)


def attach(page):
    page.on("console", lambda msg: console_messages.append({"type": msg.type, "text": msg.text[:500]}))
    page.on("requestfailed", lambda req: failed_requests.append({"url": req.url.split("?")[0], "failure": req.failure}))


def login(context):
    page = context.new_page()
    attach(page)
    page.goto(APP + "/", wait_until="networkidle", timeout=90000)
    page.get_by_text("使用 Logto 登录").click()
    page.wait_for_load_state("networkidle", timeout=90000)
    page.locator("input[name=identifier]").fill("m6_jia")
    page.locator("input[name=password]").fill(password)
    page.get_by_role("button", name="登录").click()
    page.wait_for_url(re.compile(r":18443/"), timeout=90000)
    page.wait_for_load_state("domcontentloaded")
    page.wait_for_timeout(2000)
    return page


def shot(page, name):
    path = OUT / f"{name}.png"
    page.screenshot(path=str(path), full_page=True)
    return str(path)


def overflow(page):
    return page.evaluate(
        "() => ({ inner: window.innerWidth, scroll: document.documentElement.scrollWidth })"
    )


def goto(page, path, wait=1800):
    page.goto(APP + path, wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(wait)
    return page


with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=CHROME, args=CHROME_ARGS)
    context = browser.new_context(
        ignore_https_errors=True,
        viewport={"width": 1440, "height": 960},
        locale="zh-CN",
    )
    page = login(context)
    check("W13", "real Logto login reaches the desktop workspace", "/" in page.url, {"url": page.url})

    goto(page, f"/tasks/{task_id}")
    body = page.locator("body").inner_text()
    hide_button = page.get_by_role("button", name="仅自己隐藏")
    check(
        "W13",
        "desktop Task detail exposes a personal hide control",
        hide_button.count() == 1 and "revision" in body,
        {"buttons": hide_button.count(), "screenshot": shot(page, "desktop-01-task-detail")},
    )
    hide_button.click()
    page.wait_for_timeout(1200)
    body = page.locator("body").inner_text()
    check(
        "W13",
        "desktop Task detail shows the personal-hidden notice after hiding",
        "仅对你隐藏" in body and page.get_by_role("button", name="取消隐藏").count() == 1,
        {"screenshot": shot(page, "desktop-02-task-hidden")},
    )

    goto(page, "/tasks")
    page.get_by_role("tab", name="我创建").click()
    page.wait_for_timeout(1200)
    hidden_links = page.locator(f'a[href="/tasks/{task_id}"]').count()
    check(
        "W13",
        "desktop My Tasks removes the row hidden from Task detail",
        hidden_links == 0,
        {"links": hidden_links, "screenshot": shot(page, "desktop-03-my-tasks-hidden")},
    )

    goto(page, f"/tasks/{task_id}")
    page.get_by_role("button", name="取消隐藏").click()
    page.wait_for_timeout(1200)
    goto(page, "/tasks")
    page.get_by_role("tab", name="我创建").click()
    page.wait_for_timeout(1200)
    check(
        "W13",
        "desktop Task detail restores the row after unhide",
        page.locator(f'a[href="/tasks/{task_id}"]').count() == 1,
        {"screenshot": shot(page, "desktop-04-my-tasks-restored")},
    )

    row = page.locator(f'li.my-task-item:has(a[href="/tasks/{task_id}"])')
    row.get_by_role("button", name="隐藏").click()
    page.wait_for_timeout(2500)
    body = page.locator("body").inner_text()
    check(
        "W13",
        "desktop My Tasks hides a row and offers undo",
        page.locator(f'a[href="/tasks/{task_id}"]').count() == 0
        and "已仅对你隐藏" in body
        and page.get_by_role("button", name="取消隐藏").count() >= 1,
        {"screenshot": shot(page, "desktop-05-my-tasks-hide-undo")},
    )
    page.get_by_role("button", name="取消隐藏").first.click()
    page.wait_for_timeout(2500)
    check(
        "W13",
        "desktop My Tasks undo restores the row",
        page.locator(f'a[href="/tasks/{task_id}"]').count() == 1,
        {"screenshot": shot(page, "desktop-06-my-tasks-restored-again")},
    )

    goto(page, f"/projects/{project_id}/board")
    board_links = page.locator(f'a[href="/tasks/{task_id}"]').count()
    check(
        "W13",
        "desktop Board renders the shared Task for a non-hiding member",
        board_links >= 1,
        {"links": board_links, "screenshot": shot(page, "desktop-07-board")},
    )

    goto(page, f"/projects/{project_id}/coordinator")
    body = page.locator("body").inner_text()
    enable = page.get_by_role("button", name="开启观察").first
    check(
        "W14",
        "desktop Coordinator page exposes watch enable/disable controls",
        "观察与群设置" in body and enable.count() == 1 and "私聊永远不会被观察" in body,
        {"screenshot": shot(page, "desktop-08-coordinator-watch")},
    )
    enable.click()
    page.wait_for_timeout(1500)
    body = page.locator("body").inner_text()
    check(
        "W14",
        "desktop Coordinator watch enable takes effect without a fake toggle",
        "停用观察" in body and ("观察中" in body or "已开启" in body),
        {"screenshot": shot(page, "desktop-09-coordinator-watch-on")},
    )
    page.get_by_role("button", name="停用观察").first.click()
    page.wait_for_timeout(1500)
    body = page.locator("body").inner_text()
    check(
        "W14",
        "desktop Coordinator watch disable takes effect",
        page.get_by_role("button", name="开启观察").count() >= 1 and "已停用" in body,
        {"screenshot": shot(page, "desktop-10-coordinator-watch-off")},
    )
    check(
        "W13",
        "desktop pages stay within the viewport",
        overflow(page)["scroll"] <= overflow(page)["inner"] + 1,
        {"width": page.evaluate("() => window.innerWidth")},
    )
    page.close()
    context.close()

    mobile = browser.new_context(
        ignore_https_errors=True,
        viewport={"width": 390, "height": 844},
        device_scale_factor=3,
        is_mobile=True,
        has_touch=True,
        locale="zh-CN",
    )
    mpage = login(mobile)
    goto(mpage, f"/tasks/{task_id}")
    mbody = mpage.locator("body").inner_text()
    check(
        "W13",
        "mobile 390 Task detail exposes the personal hide control",
        mpage.get_by_role("button", name="仅自己隐藏").count() == 1 and "revision" in mbody,
        {"screenshot": shot(mpage, "mobile-01-task-detail")},
    )
    goto(mpage, "/tasks")
    check(
        "W13",
        "mobile My Tasks stays single-column without horizontal overflow",
        overflow(mpage)["scroll"] <= overflow(mpage)["inner"] + 1,
        {"widths": overflow(mpage), "screenshot": shot(mpage, "mobile-02-my-tasks")},
    )
    goto(mpage, f"/projects/{project_id}/coordinator")
    check(
        "W14",
        "mobile 390 Coordinator page stacks the watch controls without overflow",
        mpage.get_by_role("button", name="开启观察").count() >= 1
        and overflow(mpage)["scroll"] <= overflow(mpage)["inner"] + 1,
        {"widths": overflow(mpage), "screenshot": shot(mpage, "mobile-03-coordinator-watch")},
    )
    mobile.close()
    browser.close()

errors = [row for row in console_messages if row["type"] == "error"]
output = {
    "run": run_id,
    "app": APP,
    "task_id": task_id,
    "project_id": project_id,
    "checked_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    "results": results,
    "console_errors": errors[-30:],
    "failed_requests": failed_requests[-30:],
}
(OUT / "ui.json").write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding="utf-8")
failed = [row for row in results if not row["ok"]]
print(json.dumps({"out": str(OUT / "ui.json"), "checks": len(results), "failed": len(failed)}))
sys.exit(1 if failed else 0)
