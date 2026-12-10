#!/usr/bin/env python3
"""m6-36 message search filters UI acceptance (read-only, real m6_jia/m6_yi).

Covers the date range plus sender filters added to the V2 search panel against
the real m6_jia / m6_yi direct room:

* API: inclusive/exclusive day bounds, sender single/multi, combination,
  empty result, cursor stability and cursor/filter mismatch rejection.
* UI: date inputs, sender multi-select, applied-filter summary, clear, no
  result, pagination with filters, jump to a hit, 390px mobile layout.

The script never sends a message and never mutates room state.
"""
from __future__ import annotations

import json
import re
import subprocess
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import urlencode

from playwright.sync_api import Page, sync_playwright

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "evidence" / "m6" / "m6-36-search-filters"
UI_DIR = EVIDENCE / "ui"
UI_DIR.mkdir(parents=True, exist_ok=True)

APP = "https://tmp-1.peri-code.dev"
AUTH = "https://auth.peri-code.dev"
KNOWN_DIRECT_ROOM = "124366c4-9fa4-4747-acb4-bf0f466f39f5"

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


def api(page: Page, path: str, method: str = "GET", payload=None):
    return page.evaluate(
        """async ({ path, method, payload }) => {
          const match = document.cookie.match(/(?:^|; )webots_csrf=([^;]+)/);
          const headers = { 'content-type': 'application/json' };
          if (match) headers['x-csrf-token'] = decodeURIComponent(match[1]);
          const response = await fetch('/api' + path, {
            method,
            headers,
            ...(payload === null || payload === undefined
              ? {}
              : { body: JSON.stringify(payload) }),
          });
          const text = await response.text();
          let json = null;
          try { json = text.length === 0 ? null : JSON.parse(text); } catch {}
          return { status: response.status, json, text: text.slice(0, 300) };
        }""",
        {"path": path, "method": method, "payload": payload},
    )


def search_api(page: Page, room_id: str, params: dict) -> dict:
    # urlencode keeps the `+HH:MM` offset of an ISO instant out of the path.
    query = urlencode(params)
    return api(page, f"/network/rooms/{room_id}/messages/search?{query}")


def local_day(stamp: str) -> date:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00")).astimezone().date()


def day_bounds(day: date) -> tuple[str, str]:
    """Local day start and the exclusive start of the next local day."""
    start = datetime(day.year, day.month, day.day).astimezone()
    end = datetime(day.year, day.month, day.day) + timedelta(days=1)
    return start.isoformat(), end.astimezone().isoformat()


def find_direct_room(jia: Page) -> tuple[str, dict]:
    rooms = api(jia, "/network/rooms?limit=50")
    candidates = [
        room for room in (rooms.get("json") or {}).get("rooms", []) if room["kind"] == "direct"
    ]
    ordered = sorted(candidates, key=lambda room: room["id"] != KNOWN_DIRECT_ROOM)
    for room in ordered:
        detail = api(jia, f"/network/rooms/{room['id']}")
        body = detail.get("json") or {}
        members = (body.get("room") or {}).get("members", [])
        if any(member["displayName"] == "乙" for member in members):
            return room["id"], body["room"]
    raise RuntimeError("m6_jia / m6_yi direct room not found")


def open_room(page: Page, room_id: str) -> None:
    page.goto(f"{APP}/messages/{room_id}", wait_until="domcontentloaded", timeout=60000)
    page.locator("#composer-body").wait_for(timeout=30000)
    page.wait_for_timeout(1500)


def open_search(page: Page) -> None:
    page.get_by_test_id("open-message-search").click()
    page.get_by_test_id("message-search").wait_for(timeout=15000)


def submit_search(page: Page) -> None:
    page.get_by_test_id("message-search").get_by_role("button", name="搜索", exact=True).click()


def wait_result(page: Page, expect: str | None = None, attempts: int = 40) -> str:
    text = ""
    for _ in range(attempts):
        panel = page.get_by_test_id("message-search-results")
        if panel.count() > 0:
            text = panel.inner_text()
            if expect is not None:
                if expect in text:
                    return text
            elif "找到" in text or "没有匹配消息" in text or "失败" in text:
                return text
        page.wait_for_timeout(500)
    return text


def hit_rows(page: Page):
    return page.get_by_test_id(re.compile(r"^message-search-hit-"))


def set_dates(page: Page, start: date | None, end: date | None) -> None:
    from_input = page.get_by_label("开始日期")
    to_input = page.get_by_label("结束日期")
    from_input.fill(start.isoformat() if start else "")
    to_input.fill(end.isoformat() if end else "")


def pick_sender(page: Page, name: str) -> None:
    page.get_by_test_id("message-search-senders-toggle").click()
    page.get_by_role("checkbox", name=f"只看 {name} 的发言").check()
    page.get_by_test_id("message-search-senders-toggle").click()


def main() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            executable_path=CHROME,
            args=["--no-proxy-server"],
        )
        jia_context = browser.new_context(
            ignore_https_errors=True,
            viewport={"width": 1440, "height": 960},
            locale="zh-CN",
        )
        jia = login(jia_context, "m6_jia", password("M6_HUMAN_M6_JIA_PASSWORD"))
        room_id, room = find_direct_room(jia)
        members = room["members"]
        check(
            "room",
            "using the m6_jia / m6_yi direct room",
            True,
            {
                "roomId": room_id,
                "members": [member["displayName"] for member in members],
                "headSeq": room["headSeq"],
                "unreadCount": room["unreadCount"],
            },
        )

        # ---- API baseline: unfiltered hits for the chosen keyword ----
        unfiltered = search_api(jia, room_id, {"q": "验收", "mode": "exact", "limit": 50})
        baseline_body = unfiltered.get("json") or {}
        baseline_hits = baseline_body.get("hits") or []
        check(
            "api-baseline",
            "the unfiltered keyword fits in one page, so counts are exact",
            unfiltered["status"] == 200
            and len(baseline_hits) > 0
            and not baseline_body.get("hasMore"),
            {
                "status": unfiltered["status"],
                "hits": len(baseline_hits),
                "hasMore": baseline_body.get("hasMore"),
            },
        )
        by_day: dict[date, list[dict]] = {}
        for hit in baseline_hits:
            by_day.setdefault(local_day(hit["createdAt"]), []).append(hit)
        day_a = max(by_day, key=lambda day: len(by_day[day]))
        day_b = day_a + timedelta(days=1)
        if day_b in by_day:
            day_b = day_a - timedelta(days=1)
        start_a, end_a = day_bounds(day_a)
        start_b, end_b = day_bounds(day_b)
        expected_day_a = len(by_day[day_a])
        senders_on_day = {}
        for hit in by_day[day_a]:
            senders_on_day.setdefault(hit["senderDisplayName"], 0)
            senders_on_day[hit["senderDisplayName"]] += 1
        sender_name = max(senders_on_day, key=lambda name: senders_on_day[name])
        sender_id = next(
            hit["senderUserId"] for hit in by_day[day_a] if hit["senderDisplayName"] == sender_name
        )
        check(
            "api-baseline-days",
            "keyword hits span identifiable local days and senders",
            True,
            {
                "day": day_a.isoformat(),
                "dayHits": expected_day_a,
                "emptyDay": day_b.isoformat(),
                "senders": senders_on_day,
            },
        )

        # ---- API: inclusive/exclusive date bounds ----
        day_a_page = search_api(
            jia,
            room_id,
            {"q": "验收", "mode": "exact", "limit": 50, "from": start_a, "to": end_a},
        )
        day_a_hits = ((day_a_page.get("json") or {}).get("hits") or [])
        in_range = all(
            datetime.fromisoformat(hit["createdAt"].replace("Z", "+00:00"))
            >= datetime.fromisoformat(start_a)
            and datetime.fromisoformat(hit["createdAt"].replace("Z", "+00:00"))
            < datetime.fromisoformat(end_a)
            for hit in day_a_hits
        )
        check(
            "api-date-range",
            "a local day returns exactly that day's hits",
            day_a_page["status"] == 200
            and len(day_a_hits) == expected_day_a
            and in_range,
            {"status": day_a_page["status"], "hits": len(day_a_hits), "inRange": in_range},
        )

        empty_day = search_api(
            jia,
            room_id,
            {"q": "验收", "mode": "exact", "limit": 50, "from": start_b, "to": end_b},
        )
        check(
            "api-date-empty",
            "the neighbour day returns no hit",
            empty_day["status"] == 200
            and len(((empty_day.get("json") or {}).get("hits") or [])) == 0,
            {"status": empty_day["status"], "hits": len((empty_day.get("json") or {}).get("hits") or [])},
        )

        # ---- API: sender filter, single and combined with the day ----
        sender_only = search_api(
            jia,
            room_id,
            {"q": "验收", "mode": "exact", "limit": 50, "senderUserIds": sender_id},
        )
        sender_hits = ((sender_only.get("json") or {}).get("hits") or [])
        check(
            "api-sender",
            "sender filter only returns that member's hits",
            sender_only["status"] == 200
            and len(sender_hits) > 0
            and all(hit["senderUserId"] == sender_id for hit in sender_hits),
            {"status": sender_only["status"], "hits": len(sender_hits), "sender": sender_name},
        )

        combined = search_api(
            jia,
            room_id,
            {
                "q": "验收",
                "mode": "exact",
                "limit": 50,
                "from": start_a,
                "to": end_a,
                "senderUserIds": sender_id,
            },
        )
        combined_hits = ((combined.get("json") or {}).get("hits") or [])
        check(
            "api-combined",
            "date + sender combination returns the intersection",
            combined["status"] == 200
            and len(combined_hits) == min(senders_on_day[sender_name], 50)
            and all(hit["senderUserId"] == sender_id for hit in combined_hits)
            and all(local_day(hit["createdAt"]) == day_a for hit in combined_hits),
            {"status": combined["status"], "hits": len(combined_hits)},
        )

        # ---- API: cursor stability and filter binding ----
        first = search_api(
            jia,
            room_id,
            {
                "q": "m6",
                "mode": "exact",
                "limit": 5,
                "from": start_a,
                "to": end_b,
                "senderUserIds": sender_id,
            },
        )
        first_body = first.get("json") or {}
        cursor = first_body.get("nextCursor")
        second = search_api(
            jia,
            room_id,
            {
                "q": "m6",
                "mode": "exact",
                "limit": 5,
                "from": start_a,
                "to": end_b,
                "senderUserIds": sender_id,
                "cursor": cursor,
            },
        ) if cursor else {"status": 0, "json": {}}
        first_ids = {hit["messageId"] for hit in first_body.get("hits") or []}
        second_hits = (second.get("json") or {}).get("hits") or []
        check(
            "api-cursor-stable",
            "the snapshot cursor resumes without repeating hits",
            first["status"] == 200
            and cursor is not None
            and second["status"] == 200
            and len(second_hits) > 0
            and not any(hit["messageId"] in first_ids for hit in second_hits),
            {
                "status": second["status"],
                "firstPage": len(first_ids),
                "secondPage": len(second_hits),
            },
        )
        mismatched = search_api(
            jia,
            room_id,
            {
                "q": "m6",
                "mode": "exact",
                "limit": 5,
                "from": start_a,
                "to": end_b,
                "senderUserIds": "00000000-0000-0000-0000-000000000000",
                "cursor": cursor,
            },
        ) if cursor else {"status": 0, "json": {}}
        check(
            "api-cursor-binding",
            "a cursor from another sender filter is rejected",
            mismatched["status"] == 400,
            {"status": mismatched["status"]},
        )
        bad_date = search_api(jia, room_id, {"q": "验收", "from": "2026-13-40"})
        check(
            "api-date-invalid",
            "an impossible date is rejected with 400",
            bad_date["status"] == 400,
            {"status": bad_date["status"]},
        )

        # ---- UI: date range + sender + summary + clear ----
        open_room(jia, room_id)
        unread_before = (api(jia, f"/network/rooms/{room_id}").get("json") or {}).get(
            "room", {}
        ).get("unreadCount")
        open_search(jia)
        jia.get_by_test_id("message-search-input").fill("验收")
        set_dates(jia, day_a, day_a)
        submit_search(jia)
        text = wait_result(jia, f"找到 {expected_day_a} 条")
        check(
            "ui-date",
            "the date picker narrows the panel to the chosen day",
            f"找到 {expected_day_a} 条" in text,
            {"text": text.splitlines()[0] if text else ""},
        )
        applied = jia.get_by_test_id("message-search-applied-filters").inner_text()
        check(
            "ui-date-summary",
            "the applied filters line shows the picked local day",
            day_a.isoformat() in applied,
            {"summary": applied},
        )
        jia.screenshot(path=str(UI_DIR / "ui-01-search-date-desktop.png"))

        pick_sender(jia, sender_name)
        submit_search(jia)
        text = wait_result(jia, f"找到 {senders_on_day[sender_name]} 条")
        rows = hit_rows(jia)
        count = rows.count()
        sender_texts = [rows.nth(index).inner_text() for index in range(count)]
        check(
            "ui-sender",
            "the sender filter and result rows agree",
            f"找到 {senders_on_day[sender_name]} 条" in text
            and count == senders_on_day[sender_name]
            and all(sender_name in row for row in sender_texts),
            {"text": text.splitlines()[0] if text else "", "rows": count},
        )
        summary = jia.get_by_test_id("message-search-applied-filters").inner_text()
        check(
            "ui-sender-summary",
            "the applied filters line shows the sender",
            f"发言人：{sender_name}" in summary,
            {"summary": summary},
        )
        jia.screenshot(path=str(UI_DIR / "ui-02-search-date-sender-desktop.png"))

        set_dates(jia, day_b, day_b)
        submit_search(jia)
        text = wait_result(jia, "没有匹配消息")
        check(
            "ui-empty",
            "a day without matches shows the empty state",
            "没有匹配消息" in text and hit_rows(jia).count() == 0,
            {"text": text.splitlines()[0] if text else ""},
        )

        jia.get_by_test_id("message-search-clear-filters").click()
        text = wait_result(jia, f"找到 {len(baseline_hits)} 条")
        cleared = jia.get_by_test_id("message-search-applied-filters").count()
        check(
            "ui-clear",
            "clearing filters re-runs the query without conditions",
            f"找到 {len(baseline_hits)} 条" in text
            and cleared == 0
            and jia.get_by_label("开始日期").input_value() == "",
            {"text": text.splitlines()[0] if text else "", "summary": cleared},
        )
        unread_after = (api(jia, f"/network/rooms/{room_id}").get("json") or {}).get(
            "room", {}
        ).get("unreadCount")
        check(
            "ui-no-read-advance",
            "searching never advances the read watermark",
            unread_after == unread_before,
            {"unreadBefore": unread_before, "unreadAfter": unread_after},
        )

        # ---- UI: pagination keeps the filters ----
        jia.get_by_test_id("message-search-input").fill("m6")
        set_dates(jia, day_a, day_b)
        pick_sender(jia, sender_name)
        submit_search(jia)
        text = wait_result(jia)
        first_rows = hit_rows(jia).count()
        more = jia.get_by_test_id("message-search-more")
        check(
            "ui-pagination-first",
            "the filtered result set paginates instead of truncating",
            f"找到 {first_rows} 条" in text and more.count() == 1,
            {"rows": first_rows, "hasMore": more.count()},
        )
        if more.count() == 1:
            more.click()
            for _ in range(40):
                if hit_rows(jia).count() > first_rows:
                    break
                jia.wait_for_timeout(500)
            loaded = hit_rows(jia).count()
            page_two_text = [hit_rows(jia).nth(index).inner_text() for index in range(loaded)]
            check(
                "ui-pagination-more",
                "load more keeps the date and sender filters",
                loaded > first_rows and all(sender_name in row for row in page_two_text),
                {"rows": loaded},
            )
            jia.screenshot(path=str(UI_DIR / "ui-03-search-pagination-desktop.png"))

        # ---- UI: jump from a filtered hit ----
        target = hit_rows(jia).first
        target_id = target.get_attribute("data-testid").replace("message-search-hit-", "")
        target.click()
        jia.get_by_test_id("message-search").wait_for(state="detached", timeout=15000)
        jia.locator(f'[data-message-id="{target_id}"]').wait_for(timeout=30000)
        check(
            "ui-jump",
            "clicking a filtered hit jumps to that message",
            True,
            {"messageId": target_id},
        )
        jia.screenshot(path=str(UI_DIR / "ui-04-jump-desktop.png"))

        # ---- Mobile 390 ----
        mobile_context = browser.new_context(
            ignore_https_errors=True,
            viewport={"width": 390, "height": 844},
            locale="zh-CN",
            is_mobile=True,
            has_touch=True,
        )
        mobile = login(mobile_context, "m6_jia", password("M6_HUMAN_M6_JIA_PASSWORD"))
        open_room(mobile, room_id)
        open_search(mobile)
        mobile.get_by_test_id("message-search-input").fill("验收")
        set_dates(mobile, day_a, day_a)
        pick_sender(mobile, sender_name)
        submit_search(mobile)
        mobile_text = wait_result(mobile, f"找到 {senders_on_day[sender_name]} 条")
        overflow = mobile.evaluate(
            "() => document.documentElement.scrollWidth - window.innerWidth"
        )
        check(
            "ui-mobile",
            "the filter row works at 390px without horizontal overflow",
            f"找到 {senders_on_day[sender_name]} 条" in mobile_text and overflow <= 0,
            {"overflow": overflow, "text": mobile_text.splitlines()[0] if mobile_text else ""},
        )
        mobile.screenshot(path=str(UI_DIR / "ui-05-search-mobile-390.png"))

        # ---- Second human: m6_yi sees the same filtered slice ----
        yi_context = browser.new_context(
            ignore_https_errors=True,
            viewport={"width": 1440, "height": 960},
            locale="zh-CN",
        )
        yi = login(yi_context, "m6_yi", password("M6_HUMAN_M6_YI_PASSWORD"))
        open_room(yi, room_id)
        open_search(yi)
        yi.get_by_test_id("message-search-input").fill("验收")
        set_dates(yi, day_a, day_a)
        pick_sender(yi, sender_name)
        submit_search(yi)
        yi_text = wait_result(yi, f"找到 {senders_on_day[sender_name]} 条")
        check(
            "ui-yi",
            "m6_yi gets the same filtered slice",
            f"找到 {senders_on_day[sender_name]} 条" in yi_text,
            {"text": yi_text.splitlines()[0] if yi_text else ""},
        )
        yi.screenshot(path=str(UI_DIR / "ui-06-search-yi-desktop.png"))

        browser.close()

    payload = {
        "app": APP,
        "roomId": room_id,
        "day": day_a.isoformat(),
        "emptyDay": day_b.isoformat(),
        "sender": sender_name,
        "checks": results,
        "passed": sum(1 for row in results if row["ok"]),
        "failed": [row["id"] for row in results if not row["ok"]],
    }
    (EVIDENCE / "ui-acceptance.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps({"passed": payload["passed"], "failed": payload["failed"]}, ensure_ascii=False))
    raise SystemExit(0 if not payload["failed"] else 1)


if __name__ == "__main__":
    main()
