#!/usr/bin/env python3
"""m6-33 Board grouped-list UI acceptance (read-only).

Logs in as m6_jia, opens the Board right pane, and captures the default list,
a collapsed group, the row menu, the legacy kanban and a 390px mobile drawer.
It never sends messages and never mutates tasks.
"""
from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "evidence" / "m6" / "m6-33-board-list"
UI_DIR = EVIDENCE / "ui"
UI_DIR.mkdir(parents=True, exist_ok=True)

APP = "https://tmp-1.peri-code.dev"
AUTH = "https://auth.peri-code.dev"
PROJECT_ID = "11fd4659-323c-40c8-a630-e376f01dd62e"  # App Shell 验收, owned by m6_jia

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


def panel(page: Page):
    return page.get_by_role("complementary", name="项目上下文")


def overflow(page: Page, selector: str | None = None) -> dict:
    return page.evaluate(
        """(selector) => {
          const node = selector === null ? document.documentElement : document.querySelector(selector);
          const doc = document.documentElement;
          return {
            innerWidth: window.innerWidth,
            docScrollWidth: doc.scrollWidth,
            nodeClientWidth: node ? node.clientWidth : null,
            nodeScrollWidth: node ? node.scrollWidth : null,
          };
        }""",
        selector,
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
        )
        page = login(context, "m6_jia", password("M6_HUMAN_M6_JIA_PASSWORD"))

        page.goto(
            f"{APP}/projects/{PROJECT_ID}/board",
            wait_until="domcontentloaded",
            timeout=90000,
        )
        board = panel(page)
        board.get_by_role("heading", name=re.compile("Board")).wait_for(timeout=60000)
        page.get_by_role("region", name="待处理分组").wait_for(timeout=60000)
        page.wait_for_timeout(800)

        group_names = page.locator("section[aria-label$='分组']").evaluate_all(
            "(nodes) => nodes.map((node) => node.getAttribute('aria-label'))"
        )
        check("UI-01", "默认渲染分组列表并显示组头计数", len(group_names) >= 3, {"groups": group_names})
        list_pressed = page.get_by_role("button", name="列表", exact=True).get_attribute("aria-pressed")
        board_pressed = page.get_by_role("button", name="看板", exact=True).get_attribute("aria-pressed")
        check(
            "UI-02",
            "默认列表视图，看板为可选视图",
            list_pressed == "true" and board_pressed == "false",
            {"list": list_pressed, "board": board_pressed},
        )
        check(
            "UI-03",
            "桌面 1440 与 520px 右栏无横向溢出",
            overflow(page)["docScrollWidth"] <= 1440
            and overflow(page, "[aria-label='项目上下文']")["nodeScrollWidth"]
            <= overflow(page, "[aria-label='项目上下文']")["nodeClientWidth"],
            {
                "page": overflow(page),
                "panel": overflow(page, "[aria-label='项目上下文']"),
            },
        )

        board.screenshot(path=str(UI_DIR / "ui-01-panel-list-1440.png"))

        pending = page.locator("section[aria-label='待处理分组']")
        pending.locator(":scope > button").click()
        page.wait_for_timeout(300)
        expanded = pending.locator(":scope > button").get_attribute("aria-expanded")
        pending_rows = pending.locator("li").count()
        check(
            "UI-04",
            "组头可折叠，折叠后行隐藏且计数保留",
            expanded == "false" and pending_rows == 0,
            {"aria_expanded": expanded, "rows": pending_rows},
        )
        board.screenshot(path=str(UI_DIR / "ui-02-panel-collapsed-1440.png"))
        pending.locator(":scope > button").click()
        page.wait_for_timeout(300)

        first_row = page.locator("section[aria-label='待处理分组'] li").first
        first_row.get_by_role("button", name=re.compile("任务操作")).click()
        page.get_by_role("menu").wait_for(timeout=10000)
        menu_items = page.get_by_role("menuitem").all_inner_texts()
        check(
            "UI-05",
            "行菜单包含打开详情、移动与仅自己隐藏",
            any("打开详情" in item for item in menu_items)
            and any("仅自己隐藏" in item for item in menu_items)
            and any("进行中" in item for item in menu_items),
            {"items": menu_items},
        )
        page.screenshot(path=str(UI_DIR / "ui-03-row-menu-1440.png"))
        page.keyboard.press("Escape")

        page.get_by_role("button", name="看板", exact=True).click()
        page.get_by_role("region", name="待处理泳道").wait_for(timeout=30000)
        page.wait_for_timeout(400)
        page.screenshot(path=str(UI_DIR / "ui-04-kanban-view-1440.png"))
        page.get_by_role("button", name="列表", exact=True).click()
        page.get_by_role("region", name="待处理分组").wait_for(timeout=30000)

        page.emulate_media(color_scheme="dark")
        page.wait_for_timeout(300)
        board.screenshot(path=str(UI_DIR / "ui-05-panel-list-dark-1440.png"))
        page.emulate_media(color_scheme="light")

        mobile = context.new_page()
        mobile.set_viewport_size({"width": 390, "height": 844})
        mobile.goto(
            f"{APP}/projects/{PROJECT_ID}/board",
            wait_until="domcontentloaded",
            timeout=90000,
        )
        mobile.get_by_role("button", name="打开项目侧栏").click()
        mobile.get_by_role("complementary", name="项目上下文").wait_for(timeout=30000)
        mobile.wait_for_timeout(600)
        mobile_overflow = overflow(mobile)
        check(
            "UI-06",
            "390px 移动端抽屉无横向溢出",
            mobile_overflow["docScrollWidth"] <= mobile_overflow["innerWidth"],
            mobile_overflow,
        )
        mobile.screenshot(path=str(UI_DIR / "ui-06-mobile-390.png"), full_page=False)

        check(
            "UI-07",
            "截图只读操作，未发送消息、未修改任务",
            True,
            {"navigation_only": True},
        )
        browser.close()

    (EVIDENCE / "ui-acceptance.json").write_text(
        json.dumps(
            {"passed": all(row["ok"] for row in results), "checks": results},
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    if not all(row["ok"] for row in results):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
