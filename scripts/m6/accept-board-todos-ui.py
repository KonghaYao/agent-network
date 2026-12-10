#!/usr/bin/env python3
"""m6-34 inline Board todo acceptance (real m6_jia).

Covers the happy path only: inline todos render, a checkbox toggles without
leaving the Board, the change persists, a temporary fourth todo demonstrates
collapsing/expanding, and the todo is removed again. It never sends messages.
"""
from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "evidence" / "m6" / "m6-34-board-todos"
UI_DIR = EVIDENCE / "ui"
UI_DIR.mkdir(parents=True, exist_ok=True)

APP = "https://tmp-1.peri-code.dev"
AUTH = "https://auth.peri-code.dev"
PROJECT_ID = "11fd4659-323c-40c8-a630-e376f01dd62e"  # App Shell 验收, m6_jia owner
TASK_TITLE = "P2 验收：Board 与任务详情"
PENDING_TODO = "验证依赖与回执"
TEMP_TODO = "验收临时：展开更多"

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


def open_board(page: Page) -> None:
    page.goto(
        f"{APP}/projects/{PROJECT_ID}/board",
        wait_until="domcontentloaded",
        timeout=90000,
    )
    panel(page).get_by_role("region", name="待处理分组").wait_for(timeout=60000)
    page.wait_for_timeout(800)


def task_row(page: Page):
    return (
        panel(page)
        .locator("section[aria-label='待处理分组'] li")
        .filter(has_text=TASK_TITLE)
        .first
    )


def todo_checkbox(row, title: str, done: bool):
    action = "标记未完成" if done else "标记完成"
    return row.get_by_role("checkbox", name=f"{action}：{title}")


def overflow(page: Page, selector: str) -> dict:
    return page.evaluate(
        """(selector) => {
          const node = document.querySelector(selector);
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

        open_board(page)
        row = task_row(page)
        row.wait_for(timeout=30000)
        for title in ("验证 Todo 勾选", "验证新增 Todo", PENDING_TODO):
            check(
                f"UI-{title}",
                f"列表行内显示 Todo：{title}",
                row.get_by_text(title, exact=False).count() == 1,
            )
        progress = row.locator("[aria-label^='Todo 进度']")
        check(
            "UI-01",
            "列表行直接显示 Todo 清单与 2/3 进度",
            progress.inner_text().strip() == "2/3" and row.get_by_text(PENDING_TODO).count() == 1,
            {"progress": progress.inner_text().strip()},
        )
        panel(page).screenshot(path=str(UI_DIR / "ui-01-inline-todos-1440.png"))

        before_url = page.url
        checkbox = todo_checkbox(row, PENDING_TODO, done=False)
        checkbox.click()
        page.wait_for_timeout(700)
        check(
            "UI-02",
            "勾选 Todo 不离开 Board",
            page.url == before_url,
            {"url": page.url},
        )
        refreshed_row = task_row(page)
        checked = todo_checkbox(refreshed_row, PENDING_TODO, done=True).is_checked()
        progress_after = refreshed_row.locator("[aria-label^='Todo 进度']").inner_text().strip()
        check(
            "UI-03",
            "勾选后复选框与进度即时变为 3/3",
            checked and progress_after == "3/3",
            {"checked": checked, "progress": progress_after},
        )
        panel(page).screenshot(path=str(UI_DIR / "ui-02-toggled-1440.png"))

        page.reload(wait_until="domcontentloaded")
        panel(page).get_by_role("region", name="待处理分组").wait_for(timeout=60000)
        page.wait_for_timeout(800)
        persisted_row = task_row(page)
        persisted = todo_checkbox(persisted_row, PENDING_TODO, done=True).is_checked()
        persisted_progress = (
            persisted_row.locator("[aria-label^='Todo 进度']").inner_text().strip()
        )
        check(
            "UI-04",
            "刷新后勾选状态由服务端保持",
            persisted and persisted_progress == "3/3",
            {"checked": persisted, "progress": persisted_progress},
        )

        # Revert the acceptance toggle so the demo task keeps its 2/3 shape.
        todo_checkbox(persisted_row, PENDING_TODO, done=True).click()
        page.wait_for_timeout(700)
        reverted_row = task_row(page)
        reverted = not todo_checkbox(reverted_row, PENDING_TODO, done=False).is_checked()
        reverted_progress = (
            reverted_row.locator("[aria-label^='Todo 进度']").inner_text().strip()
        )
        check(
            "UI-05",
            "验收勾选已回退为 2/3",
            reverted and reverted_progress == "2/3",
            {"progress": reverted_progress},
        )

        # Add a temporary fourth todo through the real detail form so the
        # collapsed/expanded states can be captured with real server data.
        task_row(page).get_by_role("link", name=re.compile(TASK_TITLE)).click()
        page.get_by_role("heading", level=1, name=TASK_TITLE).wait_for(timeout=60000)
        page.get_by_label("新 Todo 标题").fill(TEMP_TODO)
        page.get_by_role("button", name="添加", exact=True).click()
        page.get_by_text(TEMP_TODO, exact=True).wait_for(timeout=30000)
        page.wait_for_timeout(600)

        open_board(page)
        collapsed_row = task_row(page)
        expand = collapsed_row.get_by_role("button", name="展开更多（+1）")
        expand.wait_for(timeout=30000)
        check(
            "UI-06",
            "Todo 超过 3 条时默认折叠",
            expand.get_attribute("aria-expanded") == "false"
            and collapsed_row.get_by_text("验收临时：展开更多").count() == 0,
            {"aria_expanded": expand.get_attribute("aria-expanded")},
        )
        panel(page).screenshot(path=str(UI_DIR / "ui-03-collapsed-1440.png"))

        expand.click()
        page.wait_for_timeout(400)
        expanded_row = task_row(page)
        check(
            "UI-07",
            "展开更多显示第四条 Todo",
            expanded_row.get_by_role("button", name="收起").get_attribute("aria-expanded")
            == "true"
            and expanded_row.get_by_text(TEMP_TODO, exact=True).count() == 1,
        )
        panel(page).screenshot(path=str(UI_DIR / "ui-04-expanded-1440.png"))

        # Remove the temporary todo again through the detail page.
        expanded_row.get_by_role("link", name=re.compile(TASK_TITLE)).click()
        page.get_by_role("heading", level=1, name=TASK_TITLE).wait_for(timeout=60000)
        temp_item = page.get_by_text(TEMP_TODO, exact=True).locator("xpath=ancestor::li[1]")
        temp_item.get_by_role("button", name=f"删除 Todo：{TEMP_TODO}").click()
        page.get_by_role("button", name="确认", exact=True).click()
        page.get_by_text(TEMP_TODO, exact=True).wait_for(state="detached", timeout=30000)
        page.wait_for_timeout(600)
        open_board(page)
        check(
            "UI-08",
            "临时验收 Todo 已清理，列表恢复 3 条",
            task_row(page).get_by_role("button", name=re.compile("展开更多")).count() == 0,
        )

        page.emulate_media(color_scheme="dark")
        page.wait_for_timeout(400)
        panel(page).screenshot(path=str(UI_DIR / "ui-05-inline-todos-dark-1440.png"))
        page.emulate_media(color_scheme="light")

        mobile = context.new_page()
        mobile.set_viewport_size({"width": 390, "height": 844})
        mobile.goto(
            f"{APP}/projects/{PROJECT_ID}/board",
            wait_until="domcontentloaded",
            timeout=90000,
        )
        mobile.get_by_role("button", name="打开项目侧栏").click()
        mobile.get_by_role("complementary", name="项目上下文").wait_for(timeout=60000)
        mobile.wait_for_timeout(800)
        mobile_panel = overflow(mobile, "[aria-label='项目上下文']")
        mobile_doc = overflow(mobile, "html")
        mobile_row = task_row(mobile)
        check(
            "UI-09",
            "390px 移动端显示行内 Todo 且无横向溢出",
            mobile_doc["docScrollWidth"] <= mobile_doc["innerWidth"]
            and mobile_panel["nodeScrollWidth"] <= mobile_panel["nodeClientWidth"]
            and mobile_row.get_by_text(PENDING_TODO).count() == 1,
            {"page": mobile_doc, "panel": mobile_panel},
        )
        mobile.screenshot(path=str(UI_DIR / "ui-06-mobile-390.png"))

        check("UI-10", "仅 UI 验收，未发送群消息", True, {"messages_sent": 0})
        (EVIDENCE / "ui-acceptance.json").write_text(
            json.dumps(results, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        browser.close()


if __name__ == "__main__":
    main()
