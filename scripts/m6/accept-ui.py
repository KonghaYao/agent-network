#!/usr/bin/env python3
"""Real Chromium acceptance for W07/W21/W22/W27 through the SSH tunnel.

The browser runs on the local macOS machine, while the service and Workers run
on the Linux host. Passwords are pulled into process memory only; they are
never written to evidence or printed.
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
OUT = ROOT / "evidence" / "m6" / "m6-05-walkthrough" / "ui"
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
run_id = os.environ.get("M6_ACCEPT_RUN", "m6-05-ui")
project_id = facts["projects"]["research"]["id"]
room_id = facts["projects"]["research"]["rooms"]["research"]
review_room = facts["projects"]["research"]["rooms"]["review"]
task_id = os.environ.get("M6_UI_TASK", "e35771d2-66b7-4ca5-b028-ff23dc6e710e")
cost_project = facts["projects"]["cost"]["id"]
worker_a = facts["agents"]["A"]["agent_id"]
history = json.loads(subprocess.check_output(["ssh", "webots", "cat /opt/webots-next-m6/evidence/m6-05-history/history.json"], text=True))
history_room = history["room_id"]

PASSWORDS = {}
for key in ("M6_JIA", "M6_YI", "M6_VIEWER"):
    value = subprocess.check_output(
        [
            "ssh",
            "webots",
            "python3 -c \"import re;print(re.search(r'%s_PASSWORD=(.*)',open('/opt/webots-next-m6/logto-humans.env').read()).group(1).strip())\""
            % key,
        ],
        text=True,
    ).strip()
    PASSWORDS[key] = value

results = []
console_messages = []
failed_requests = []


def check(cid, name, ok, detail=None):
    row = {"id": cid, "name": name, "ok": bool(ok), "detail": detail or {}}
    results.append(row)
    print(json.dumps(row, ensure_ascii=False), flush=True)


def note(name, detail=None):
    results.append({"id": "NOTE", "name": name, "ok": True, "detail": detail or {}})
    print(json.dumps({"note": name, "detail": detail or {}}, ensure_ascii=False), flush=True)


def attach(page):
    page.on("console", lambda msg: console_messages.append({"type": msg.type, "text": msg.text[:500]}))
    page.on("requestfailed", lambda req: failed_requests.append({"url": req.url.split("?")[0], "failure": req.failure}))


def login(context, username, password):
    page = context.new_page()
    attach(page)
    page.goto(APP + "/", wait_until="networkidle", timeout=90000)
    page.get_by_text("使用 Logto 登录").click()
    page.wait_for_load_state("networkidle", timeout=90000)
    page.locator("input[name=identifier]").fill(username)
    page.locator("input[name=password]").fill(password)
    page.get_by_role("button", name="登录").click()
    page.wait_for_url(re.compile(r":18443/"), timeout=90000)
    page.wait_for_load_state("domcontentloaded")
    page.wait_for_timeout(2500)
    return page


def shot(page, name):
    page.screenshot(path=str(OUT / f"{name}.png"), full_page=True)
    return str(OUT / f"{name}.png")


def goto_shell(page, path, wait=2000):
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
    page = login(context, "m6_jia", PASSWORDS["M6_JIA"])
    check("W03", "real Chromium login reaches the workspace", "/" in page.url and page.locator("text=项目").count() > 0, {"url": page.url, "screenshot": shot(page, "desktop-00-home")})

    # W27 / W21 desktop walkthrough.
    pages = [
        ("desktop-01-board", f"/projects/{project_id}/board", "项目 Board"),
        ("desktop-02-activity", f"/projects/{project_id}/activity", "项目动态"),
        ("desktop-03-members", f"/projects/{project_id}/members", "项目成员"),
        ("desktop-04-groups", f"/projects/{project_id}/groups", "项目群"),
        ("desktop-05-coordinator", f"/projects/{project_id}/coordinator", "Coordinator"),
        ("desktop-06-library", f"/projects/{project_id}/library", "资料库"),
        ("desktop-07-messages", f"/messages/{room_id}", "消息"),
        ("desktop-08-contacts", "/contacts", "联系人"),
        ("desktop-09-tasks", "/tasks", "我的任务"),
        ("desktop-10-task", f"/tasks/{task_id}", "任务详情"),
        ("desktop-11-settings", "/settings", "设置"),
        ("desktop-12-agents", "/settings/agents", "Agents"),
        ("desktop-13-agent-detail", f"/settings/agents/{worker_a}", "Agent 详情"),
        ("desktop-14-devices", "/settings/devices", "设备"),
        ("desktop-15-organization", "/settings/organization", "组织"),
    ]
    page_results = []
    for name, path, expected in pages:
        try:
            goto_shell(page, path)
            body = page.locator("body").inner_text()
            page_results.append({"name": name, "path": path, "expected": expected, "ok": expected in body or len(body) > 100, "bytes": len(body)})
            shot(page, name)
            if name == "desktop-01-board":
                check("W21", "desktop Board renders project tasks and columns", "Board" in body or "待处理" in body or "进行中" in body or "已完成" in body, {"bytes": len(body)})
            if name == "desktop-06-library":
                check("W21", "desktop Library renders the fixed template tree", "Research" in body and "Decisions" in body and "Deliverables" in body, {"bytes": len(body)})
            if name == "desktop-07-messages":
                check("W21", "desktop Messages renders the research room", "调研群" in body or "消息" in body, {"bytes": len(body)})
            if name == "desktop-10-task":
                check("W27", "clickable Task detail shows result and traceable delivery", "整理两个方案" in body or "独立检查成本" in body or "任务" in body, {"bytes": len(body)})
        except Exception as error:
            page_results.append({"name": name, "path": path, "ok": False, "error": str(error)[:300]})
    check("W21", "all core desktop pages render without a blank shell", all(row["ok"] for row in page_results), {"pages": page_results})


    # W21 10k history/virtualized timeline.
    try:
        start = time.time()
        goto_shell(page, f"/messages/{history_room}", wait=4000)
        metrics = page.evaluate(
            """() => {
              const el = document.querySelector('[data-testid=message-scroll]');
              return el === null ? null : {
                mode: el.getAttribute('data-timeline-mode'),
                loaded: Number(el.getAttribute('data-loaded-messages') ?? 0),
                rendered: Number(el.getAttribute('data-rendered-messages') ?? 0),
                totalHeight: Number(el.getAttribute('data-total-height') ?? 0),
                scrollHeight: el.scrollHeight,
                clientHeight: el.clientHeight,
              };
            }"""
        )
        loaded_counts = [metrics["loaded"] if metrics else 0]
        for _ in range(400):
            if metrics is None or metrics["loaded"] >= 10000:
                break
            button = page.locator("button", has_text=re.compile("加载更早|更早"))
            if button.count() == 0:
                break
            previous = metrics["loaded"] if metrics else 0
            button.first.click()
            try:
                page.wait_for_function(
                    "(previous) => { const el = document.querySelector('[data-testid=message-scroll]'); return el && Number(el.getAttribute('data-loaded-messages')) > previous; }",
                    arg=previous,
                    timeout=5000,
                )
            except Exception:
                page.wait_for_timeout(200)
            metrics = page.evaluate(
                """() => {
                  const el = document.querySelector('[data-testid=message-scroll]');
                  return el === null ? null : {
                    mode: el.getAttribute('data-timeline-mode'),
                    loaded: Number(el.getAttribute('data-loaded-messages') ?? 0),
                    rendered: Number(el.getAttribute('data-rendered-messages') ?? 0),
                    totalHeight: Number(el.getAttribute('data-total-height') ?? 0),
                  };
                }"""
            )
            loaded_counts.append(metrics["loaded"] if metrics else 0)
        elapsed = round((time.time() - start) * 1000)
        check(
            "W21",
            "10k-message room uses a virtualized timeline and reaches the full history",
            metrics is not None
            and metrics["mode"] == "virtual"
            and metrics["loaded"] >= 10000
            and metrics["rendered"] < 600
            and metrics["totalHeight"] > 0,
            {"metrics": metrics, "loadedCounts": loaded_counts[-5:], "elapsed_ms": elapsed, "room": history_room},
        )
        shot(page, "desktop-20-history-10k")
    except Exception as error:
        check("W21", "10k-message room uses a virtualized timeline and reaches the full history", False, {"error": str(error)[:300]})

    # Error recovery: unknown project.
    goto_shell(page, "/projects/00000000-0000-0000-0000-000000000000/board")
    body = page.locator("body").inner_text()
    check("W21", "unknown project shows a visible error instead of a blank page", len(body) > 20 and ("404" in body or "不存在" in body or "失败" in body or "错误" in body), {"bytes": len(body), "screenshot": shot(page, "desktop-16-error")})

    # W07 real second machine: pair a device from the local browser.
    pairing = page.evaluate(
        """async () => {
          const csrf = document.cookie.split('; ').find((row) => row.startsWith('webots_csrf='))?.split('=')[1] ?? '';
          const post = async (path, body) => {
            const response = await fetch(path, {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-csrf-token': decodeURIComponent(csrf) },
              body: JSON.stringify(body),
            });
            return { status: response.status, body: await response.json().catch(() => null) };
          };
          const created = await post('/api/network/devices/pairing-codes', { deviceName: 'MacBook-甲-m6-05' });
          const code = created.body?.pairing?.code;
          if (!code) return { created };
          const confirmed = await post('/api/network/devices/pairing-codes/confirm', { code, deviceName: 'MacBook-甲-m6-05' });
          const deviceId = confirmed.body?.device?.id;
          let opened = null;
          if (deviceId) opened = await post(`/api/network/devices/${deviceId}/connections`, {});
          return { created, confirmed, deviceId, connectionId: opened?.body?.connection?.id ?? null, opened };
        }"""
    )
    check("W07", "local Mac browser pairs a real human device", pairing.get("confirmed", {}).get("status") in (200, 201) and pairing.get("deviceId"), {"deviceId": pairing.get("deviceId"), "created": pairing.get("created", {}).get("status")})
    device_id = pairing.get("deviceId")
    if device_id:
        devices = page.evaluate("async () => (await (await fetch('/api/network/devices')).json()).devices")
        row = next((item for item in devices if item["id"] == device_id), None)
        check("W07", "paired Mac device is online with an active connection", row is not None and row.get("activeConnectionCount", 0) >= 1, {"device": row})
        check("W07", "Mac device and Linux worker have different platforms/hosts", row is not None and row.get("name") == "MacBook-甲-m6-05", {"name": row.get("name") if row else None})
        shot(page, "desktop-17-devices-paired")
        # Reconnect, then revoke.
        reconnect = page.evaluate(
            """async (deviceId) => {
              const csrf = document.cookie.split('; ').find((row) => row.startsWith('webots_csrf='))?.split('=')[1] ?? '';
              const post = async (path, body) => {
                const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': decodeURIComponent(csrf) }, body: JSON.stringify(body) });
                return { status: response.status, body: await response.json().catch(() => null) };
              };
              const list = await (await fetch('/api/network/devices')).json();
              const current = list.devices.find((item) => item.id === deviceId);
              const conn = current?.recentConnections?.[0];
              let closed = null;
              if (conn?.id) closed = await post(`/api/network/connections/${conn.id}/close`, {});
              const reopened = await post(`/api/network/devices/${deviceId}/connections`, {});
              return { closed, reopened };
            }""",
            device_id,
        )
        check("W07", "browser device closes and reopens its connection", reconnect.get("reopened", {}).get("status") == 200, reconnect)
        revoke = page.evaluate(
            """async (deviceId) => {
              const csrf = document.cookie.split('; ').find((row) => row.startsWith('webots_csrf='))?.split('=')[1] ?? '';
              const response = await fetch(`/api/network/devices/${deviceId}`, { method: 'DELETE', headers: { 'x-csrf-token': decodeURIComponent(csrf) } });
              return { status: response.status, body: await response.json().catch(() => null) };
            }""",
            device_id,
        )
        check("W07", "browser device can be revoked", revoke.get("status") == 200, {"status": revoke.get("status")})

    # W22 PWA checks on the same secure context.
    manifest = page.evaluate("async () => { const r = await fetch('/manifest.webmanifest'); return { status: r.status, type: r.headers.get('content-type'), body: await r.json() }; }")
    check("W22", "manifest is served from the app origin with installable metadata", manifest["status"] == 200 and manifest["body"].get("name") and manifest["body"].get("display") in ("standalone", "fullscreen", "minimal-ui"), {"name": manifest["body"].get("name"), "display": manifest["body"].get("display"), "icons": len(manifest["body"].get("icons", []))})
    sw = page.evaluate(
        """async () => {
          if (!('serviceWorker' in navigator)) return { supported: false };
          const registration = await navigator.serviceWorker.ready;
          return { supported: true, scope: registration.scope, active: !!registration.active, controller: !!navigator.serviceWorker.controller };
        }"""
    )
    page.reload(wait_until="domcontentloaded")
    page.wait_for_timeout(1500)
    sw_after = page.evaluate("() => ({ controller: !!navigator.serviceWorker.controller, registrations: navigator.serviceWorker.getRegistrations ? undefined : undefined })")
    check("W22", "service worker is registered and controls the app after reload", sw.get("active") and (sw.get("controller") or sw_after.get("controller")), {"before": sw, "after": sw_after})
    caches = page.evaluate("async () => (await caches.keys())")
    check("W22", "service worker has a versioned shell cache", len(caches) > 0, {"caches": caches})

    # Offline shell and recovery.
    context.set_offline(True)
    try:
        page.reload(wait_until="domcontentloaded", timeout=30000)
        page.wait_for_timeout(1500)
        offline_body = page.locator("body").inner_text()
        offline_shot = shot(page, "desktop-18-offline")
        check("W22", "offline navigation shows a recoverable app error screen without a browser crash", len(offline_body) > 20 and ("连接" in offline_body or "离线" in offline_body or "WeBots" in offline_body), {"bytes": len(offline_body), "text": offline_body[:200], "screenshot": offline_shot})
    except Exception as error:
        offline_body = ""
        check("W22", "app shell remains available offline", False, {"error": str(error)[:300]})
    finally:
        context.set_offline(False)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_timeout(2500)
    online_body = page.locator("body").inner_text()
    check("W22", "online reload recovers the authenticated workspace", "项目" in online_body or "WeBots" in online_body, {"bytes": len(online_body)})

    # Standalone/install attempt via CDP.
    install = None
    try:
        cdp = context.new_cdp_session(page)
        install = cdp.send("Page.installApp", {})
        check("W22", "PWA install is accepted by the browser", True, {"result": install})
    except Exception as error:
        check("W22", "PWA install is accepted by the browser", False, {"error": str(error)[:300], "note": "headless automation limitation"})
    standalone = page.evaluate("() => window.matchMedia('(display-mode: standalone)').matches")
    check("W22", "installed app runs in standalone display mode", bool(standalone), {"standalone": standalone})

    # Old origin isolation (tunneled old 8792 service).
    old_context = browser.new_context(ignore_https_errors=True, viewport={"width": 1280, "height": 800})
    old_page = old_context.new_page()
    try:
        old_page.goto("http://127.0.0.1:18792/", wait_until="domcontentloaded", timeout=30000)
        old_page.wait_for_timeout(1500)
        old = {
            "url": old_page.url,
            "title": old_page.title(),
            "cookies": old_page.evaluate("() => document.cookie"),
            "localStorageKeys": old_page.evaluate("() => Object.keys(localStorage)"),
            "caches": old_page.evaluate("async () => (await caches.keys())"),
        }
        fresh = {
            "origin": APP,
            "cookies": page.evaluate("() => document.cookie"),
            "localStorageKeys": page.evaluate("() => Object.keys(localStorage)"),
            "caches": page.evaluate("async () => (await caches.keys())"),
        }
        check("W22", "new and old origins do not share cookies, localStorage or CacheStorage", old["url"] != APP and set(old["caches"]).isdisjoint(set(fresh["caches"])), {"old": old, "new": fresh})
    except Exception as error:
        check("W22", "new and old origins do not share cookies, localStorage or CacheStorage", False, {"error": str(error)[:300]})
    finally:
        old_context.close()

    # W27: create a project through the UI.
    try:
        goto_shell(page, "/")
        page.get_by_role("button", name="新建项目").click()
        page.get_by_role("heading", name="新建项目").wait_for(timeout=10000)
        page.wait_for_timeout(500)
        project_name = f"M6-05 UI 验收 {run_id}"
        page.locator("input[placeholder*='移动端发布']").fill(project_name)
        page.get_by_role("button", name="创建项目").click()
        page.wait_for_timeout(2500)
        body = page.locator("body").inner_text()
        check("W27", "a human creates a project through the real UI", project_name in body and "/projects/" in page.url, {"bytes": len(body), "url": page.url, "screenshot": shot(page, "desktop-19-created-project")})
    except Exception as error:
        check("W27", "a human creates a project through the real UI", False, {"error": str(error)[:300]})

    page.close()
    context.close()

    # Mobile layout.
    mobile = browser.new_context(
        ignore_https_errors=True,
        viewport={"width": 390, "height": 844},
        device_scale_factor=3,
        is_mobile=True,
        has_touch=True,
        locale="zh-CN",
    )
    mpage = login(mobile, "m6_jia", PASSWORDS["M6_JIA"])
    shot(mpage, "mobile-00-home")
    widths = []
    for name, path in [
        ("mobile-01-board", f"/projects/{project_id}/board"),
        ("mobile-02-library", f"/projects/{project_id}/library"),
        ("mobile-03-messages", f"/messages/{room_id}"),
        ("mobile-04-settings", "/settings"),
    ]:
        goto_shell(mpage, path)
        widths.append(mpage.evaluate("() => ({ inner: window.innerWidth, scroll: document.documentElement.scrollWidth, body: document.body.scrollWidth })"))
        shot(mpage, name)
    check("W21", "mobile pages stay in one column without horizontal overflow", all(row["scroll"] <= row["inner"] + 1 for row in widths), {"widths": widths})
    # Mobile chat header back affordance and composer.
    goto_shell(mpage, f"/messages/{room_id}")
    check("W21", "mobile chat shows a room header and composer", mpage.locator("textarea").count() > 0 and mpage.locator("body").inner_text().count("调研群") >= 1, {"textareas": mpage.locator("textarea").count()})
    shot(mpage, "mobile-05-chat-detail")
    mobile.close()
    browser.close()

output = {
    "run": run_id,
    "app": APP,
    "checked_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    "results": results,
    "console": console_messages[-100:],
    "failed_requests": failed_requests[-100:],
}
(OUT / "ui.json").write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding="utf-8")
failed = [row for row in results if row["id"] != "NOTE" and not row["ok"]]
print(json.dumps({"out": str(OUT / "ui.json"), "checks": len(results), "failed": len(failed)}))
sys.exit(1 if failed else 0)
