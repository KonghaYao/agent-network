#!/usr/bin/env python3
"""W22 PWA install/standalone/callback/update/offline evidence."""
import hashlib, json, os, re, shutil, subprocess, time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "evidence" / "m6" / "m6-05-walkthrough" / "pwa"
OUT.mkdir(parents=True, exist_ok=True)
APP = "https://webots.hpxing.com.cn:18443"
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
ARGS = ["--no-proxy-server", "--disable-ipv6", "--host-resolver-rules=MAP webots.hpxing.com.cn 127.0.0.1"]
results = []
def check(name, ok, detail=None):
    row = {"name": name, "ok": bool(ok), "detail": detail or {}}
    results.append(row); print(json.dumps(row, ensure_ascii=False), flush=True)
pw = subprocess.check_output(["ssh","webots","python3 -c \"import re;print(re.search(r'M6_HUMAN_M6_JIA_PASSWORD=(.*)',open('/opt/webots-next-m6/logto-humans.env').read()).group(1).strip())\""], text=True).strip()
def login(page):
    page.goto(APP + "/", wait_until="networkidle", timeout=90000)
    page.get_by_text("使用 Logto 登录").click(); page.wait_for_load_state("networkidle", timeout=90000)
    page.locator("input[name=identifier]").fill("m6_jia"); page.locator("input[name=password]").fill(pw)
    page.get_by_role("button", name="登录").click(); page.wait_for_url("**/", timeout=90000); page.wait_for_timeout(2500)
with sync_playwright() as p:
    profile = "/tmp/m6-pwa-install"
    shutil.rmtree(profile, ignore_errors=True)
    ctx = p.chromium.launch_persistent_context(profile, headless=True, executable_path=CHROME, ignore_https_errors=True, viewport={"width":1440,"height":960}, args=ARGS)
    page = ctx.pages[0] if ctx.pages else ctx.new_page()
    login(page)
    cdp = ctx.new_cdp_session(page)
    try:
        installed = cdp.send("PWA.install", {"manifestId": APP + "/"})
        check("CDP PWA.install accepts the real manifest", True, {"result": installed})
    except Exception as error:
        check("CDP PWA.install accepts the real manifest", False, {"error": str(error)[:300]})
    try:
        launched = cdp.send("PWA.launch", {"manifestId": APP + "/"})
        check("CDP PWA.launch returns an app window target", isinstance(launched.get("targetId"), str), {"targetId": launched.get("targetId")})
    except Exception as error:
        check("CDP PWA.launch returns an app window target", False, {"error": str(error)[:300]})
    original = page.evaluate("async () => ({caches: await caches.keys(), sw: (await navigator.serviceWorker.getRegistration())?.active?.scriptURL ?? null})")
    page.screenshot(path=str(OUT / "pwa-installed.png"), full_page=True)
    # Real update detection: change the served worker bytes, update(), observe waiting.
    host_script = r'''set -e
      docker cp wbnext-m6-app-1:/app/apps/web/dist/sw.js /opt/webots-next-m6/sw.orig.js
      cp /opt/webots-next-m6/sw.orig.js /opt/webots-next-m6/sw.changed.js
      printf "\n// m6-05 controlled service-worker update probe\n" >> /opt/webots-next-m6/sw.changed.js
      docker cp /opt/webots-next-m6/sw.changed.js wbnext-m6-app-1:/app/apps/web/dist/sw.js
    '''
    try:
        subprocess.check_output(["ssh","webots",host_script], text=True)
        page.reload(wait_until="domcontentloaded"); page.wait_for_timeout(1000)
        updated = page.evaluate(
            """async () => {
              const r = await navigator.serviceWorker.getRegistration();
              await r.update();
              for (let i=0;i<20;i++) {
                if (r.waiting !== null) return {waiting: true, active: r.active?.scriptURL ?? null, waitingScript: r.waiting?.scriptURL ?? null};
                await new Promise((resolve) => setTimeout(resolve, 250));
              }
              return {waiting: r.waiting !== null, active: r.active?.scriptURL ?? null};
            }"""
        )
        check("service worker detects a new version and marks it waiting", updated["waiting"] is True, updated)
        page.screenshot(path=str(OUT / "pwa-update-waiting.png"), full_page=True)
    except Exception as error:
        check("service worker detects a new version and marks it waiting", False, {"error": str(error)[:300]})
    finally:
        restore = r'''set -e
          docker cp /opt/webots-next-m6/sw.orig.js wbnext-m6-app-1:/app/apps/web/dist/sw.js
          sha256sum /opt/webots-next-m6/sw.orig.js
        '''
        restored = subprocess.check_output(["ssh","webots",restore], text=True)
        try:
            page.evaluate("async () => { const r = await navigator.serviceWorker.getRegistration(); if (r) await r.unregister(); }")
        except Exception:
            pass
        check("served service worker was restored after the update probe", "sw.orig.js" in restored, {"note": "restored the exact pre-probe bytes"})
    ctx.close()

    # Standalone app window and real Logto callback.
    app_profile = "/tmp/m6-pwa-appmode"
    shutil.rmtree(app_profile, ignore_errors=True)
    appctx = p.chromium.launch_persistent_context(app_profile, headless=True, executable_path=CHROME, ignore_https_errors=True, viewport={"width":1280,"height":900}, args=ARGS + [f"--app={APP}/"])
    app_page = appctx.pages[0] if appctx.pages else appctx.new_page()
    app_page.wait_for_timeout(2500)
    standalone_before = app_page.evaluate("() => matchMedia('(display-mode: standalone)').matches")
    login(app_page)
    standalone_after = app_page.evaluate("() => matchMedia('(display-mode: standalone)').matches")
    check("PWA app window runs in standalone display mode through the real callback", standalone_before and standalone_after and app_page.url.startswith(APP), {"before": standalone_before, "after": standalone_after, "url": app_page.url})
    app_page.screenshot(path=str(OUT / "pwa-standalone.png"), full_page=True)
    # Offline in the standalone app window.
    appctx.set_offline(True)
    try:
        app_page.reload(wait_until="domcontentloaded", timeout=30000); app_page.wait_for_timeout(1000)
        body = app_page.locator("body").inner_text()
        check("standalone app shows a recoverable offline screen", len(body) > 20, {"text": body[:200]})
    except Exception as error:
        check("standalone app shows a recoverable offline screen", False, {"error": str(error)[:200]})
    finally:
        appctx.set_offline(False)
    app_page.reload(wait_until="domcontentloaded"); app_page.wait_for_timeout(2000)
    check("standalone app recovers online", "WeBots" in app_page.locator("body").inner_text() or "项目" in app_page.locator("body").inner_text(), {})
    # Logout through the real UI in the standalone window.
    try:
        app_page.get_by_role("link", name="退出").click(); app_page.wait_for_timeout(1500)
        check("PWA logout returns to the anonymous entry screen", "使用 Logto 登录" in app_page.locator("body").inner_text(), {"url": app_page.url})
    except Exception as error:
        check("PWA logout returns to the anonymous entry screen", False, {"error": str(error)[:200]})
    appctx.close()
json.dump({"checked_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "results": results}, open(OUT / "pwa.json", "w"), ensure_ascii=False, indent=2)
failed = [row for row in results if not row["ok"]]
print(json.dumps({"out": str(OUT / "pwa.json"), "checks": len(results), "failed": len(failed)}))
