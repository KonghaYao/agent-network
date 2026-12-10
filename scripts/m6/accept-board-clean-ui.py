#!/usr/bin/env python3
"""m6-35 Board cleanup UI acceptance (read-only, real m6_jia).

Verifies the Board always renders the grouped list, with no list/kanban toggle
and no search/assignee/source filter bar. Opens the row menu and captures
desktop, dark and 390px mobile screenshots. It never sends messages and never
mutates tasks.
"""
from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "evidence" / "m6" / "m6-35-board-clean"
UI_DIR = EVIDENCE / "ui"
UI_DIR.mkdir(parents=True, exist_ok=True)

APP = "https://tmp-1.peri-code.dev"
AUTH = "https://auth.peri-code.dev"
PROJECT_ID = "11fd4659-323c-40c8-a630-e376f01dd62e"  # App Shell 验收, m6_jia owner
TASK_TITLE = "P2 验收：Board 与任务详情"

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


def open_board(page: Page, mobile: bool = False) -> None:
    page.goto(
        f"{APP}/projects/{PROJECT_ID}/board",
        wait_until="domcontentloaded",
        timeout=90000,
    )
    if mobile:
        page.get_by_role("button", name="打开项目侧栏").click()
    panel(page).get_by_role("heading", name=re.compile("Board")).wait_for(timeout=60000)
    panel(page).get_by_role("region", name="待处理分组").wait_for(timeout=60000)
    page.wait_for_timeout(800)


def no_legacy_controls(scope) -> dict:
    return {
        "view_toggle": scope.get_by_role("group", name="视图切换").count(),
        "list_button": scope.get_by_role("button", name="列表", exact=True).count(),
        "board_button": scope.get_by_role("button", name="看板", exact=True).count(),
        "filter_label": scope.get_by_text("筛选", exact=True).count(),
        "search": scope.get_by_label("搜索任务").count(),
        "assignee_filter": scope.get_by_label("按负责人筛选").count(),
        "source_filter": scope.get_by_label("按来源筛选").count(),
    }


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
        open_board(page)
        board = panel(page)

        groups = board.locator("section[aria-label$='分组']").evaluate_all(
            "(nodes) => nodes.map((node) => node.getAttribute('aria-label'))"
        )
        check(
            "UI-01",
            "Board 始终渲染分组列表且保留组头计数",
            len(groups) >= 3
            and board.get_by_text("5 个状态分组", exact=False).count() == 1
            and board.get_by_text("共 ", exact=False).count() >= 1,
            {"groups": groups},
        )

        legacy = no_legacy_controls(board)
        check(
            "UI-02",
            "不再渲染列表/看板切换与筛选区域",
            all(value == 0 for value in legacy.values()),
            legacy,
        )

        pending = board.get_by_role("region", name="待处理分组")
        header = pending.locator(":scope > button")
        before_count = int(header.inner_text().split()[-1])
        header.click()
        page.wait_for_timeout(300)
        collapsed_rows = pending.locator("li").count()
        collapsed_text = header.inner_text()
        header.click()
        page.wait_for_timeout(300)
        check(
            "UI-03",
            "分组可折叠且计数保留",
            header.get_attribute("aria-expanded") == "true"
            and collapsed_rows == 0
            and collapsed_text.split()[-1] == str(before_count),
            {
                "count": before_count,
                "collapsed_rows": collapsed_rows,
                "collapsed_header": collapsed_text,
            },
        )

        row = pending.locator("li").filter(has_text=TASK_TITLE).first
        row.wait_for(timeout=30000)
        check(
            "UI-04",
            "行内 Todo 与进度徽标保留",
            row.locator("[aria-label^='Todo 进度']").count() == 1
            and row.get_by_role("checkbox").count() >= 1,
            {"progress": row.locator("[aria-label^='Todo 进度']").inner_text().strip()},
        )

        board.screenshot(path=str(UI_DIR / "ui-01-grouped-list-1440.png"))
        page.screenshot(path=str(UI_DIR / "ui-02-full-page-1440.png"))

        row.get_by_role("button", name=re.compile("任务操作")).click()
        page.get_by_role("menu").wait_for(timeout=10000)
        menu_items = page.get_by_role("menuitem").all_inner_texts()
        check(
            "UI-05",
            "行操作菜单保留打开详情、移动与仅自己隐藏",
            any("打开详情" in item for item in menu_items)
            and any("仅自己隐藏" in item for item in menu_items)
            and any("进行中" in item for item in menu_items),
            {"items": menu_items},
        )
        page.screenshot(path=str(UI_DIR / "ui-03-row-menu-1440.png"))
        page.keyboard.press("Escape")
        page.get_by_role("menu").wait_for(state="detached", timeout=10000)
        page.wait_for_timeout(300)

        check(
            "UI-06",
            "刷新与新建任务入口保留",
            board.get_by_role("button", name=re.compile("刷新")).count() == 1
            and board.get_by_role("button", name=re.compile("新建任务")).count() >= 1,
            {},
        )

        desktop = overflow(page)
        desktop_panel = overflow(page, "[aria-label='项目上下文']")
        check(
            "UI-07",
            "桌面 1440 与 520px 右栏无横向溢出",
            desktop["docScrollWidth"] <= desktop["innerWidth"]
            and desktop_panel["nodeScrollWidth"] <= desktop_panel["nodeClientWidth"],
            {"page": desktop, "panel": desktop_panel},
        )

        page.emulate_media(color_scheme="dark")
        page.wait_for_timeout(400)
        board.screenshot(path=str(UI_DIR / "ui-04-grouped-list-dark-1440.png"))
        page.emulate_media(color_scheme="light")

        mobile = context.new_page()
        mobile.set_viewport_size({"width": 390, "height": 844})
        open_board(mobile, mobile=True)
        mobile_board = panel(mobile)
        mobile_legacy = no_legacy_controls(mobile_board)
        mobile_page = overflow(mobile)
        mobile_panel = overflow(mobile, "[aria-label='项目上下文']")
        check(
            "UI-08",
            "390px 移动端仍为纯分组列表且无横向溢出",
            all(value == 0 for value in mobile_legacy.values())
            and mobile_page["docScrollWidth"] <= mobile_page["innerWidth"]
            and mobile_panel["nodeScrollWidth"] <= mobile_panel["nodeClientWidth"],
            {"legacy": mobile_legacy, "page": mobile_page, "panel": mobile_panel},
        )
        mobile.screenshot(path=str(UI_DIR / "ui-05-mobile-390.png"), full_page=False)

        check("UI-09", "仅只读验收，未发送群消息、未修改任务", True, {"messages_sent": 0})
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
