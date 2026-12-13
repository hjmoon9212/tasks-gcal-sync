/**
 * 📥 Inbox · GCal 캘린더 이동(0.14.0) — 순수 함수와 TaskWriter 훅.
 *
 * 엔진 전체 흐름은 tests/golden/engine.inbox.* · engine.relink.* 가 고정한다. 여기서는 그 흐름이
 * 기대는 규칙 하나하나를 표로 본다.
 */
import { installFakeEnv } from "./helpers/fakeEnv";
installFakeEnv();

import { TFile } from "obsidian";
import { eq, ok, done } from "./helpers/assert";
import { DEFAULT_SETTINGS, PluginSettings } from "../src/settings/Settings";
import {
  blockTaskId,
  calendarTagFor,
  inboxCandidate,
  targetCalendar,
  virtualizeInbox,
} from "../src/sync/inbox";
import { setRoutingTag } from "../src/write/routingTag";
import { TaskWriter } from "../src/write/TaskWriter";
import { parseTaskLine } from "../src/shared/tasks/TaskLine";
import { VaultTask } from "../src/data/TaskRepository";
import { inboxPreviewText, inboxPreviewPath } from "../src/plugin/inboxPreview";
import { decideReconcile, DecideInput, RECHECK_REMOTE_HOLDS, RETRYING_HOLDS } from "../src/sync/reconcile";
import { searchCalendars } from "../src/sync/engine/phases/relinkMoved";

const S = (over: Partial<PluginSettings> = {}): PluginSettings => ({
  ...DEFAULT_SETTINGS,
  defaultCalendarId: "cal-p",
  defaultCalendarName: "Personal",
  inboxCalendarId: "cal-inbox",
  inboxCalendarName: "Inbox",
  calendars: [
    { id: "cal-p", name: "Personal" },
    { id: "cal-g", name: "Growth" },
    { id: "cal-inbox", name: "Inbox" },
    { id: "cal-h", name: "Holidays in South Korea" },
  ],
  ...over,
});

function vt(raw: string, path = "note.md", line = 0): VaultTask {
  return { ...parseTaskLine(raw, "#task")!, path, line, raw };
}

// ── setRoutingTag ──────────────────────────────────────────────────────────
{
  const G = "#task";
  eq(
    setRoutingTag("- [ ] #task 책 정리 📅 2026-12-20 🆔 ab12cd", "#gcal/Growth", G),
    "- [ ] #task #gcal/Growth 책 정리 📅 2026-12-20 🆔 ab12cd",
    "태그 없음 → globalFilter 바로 뒤에 넣는다"
  );
  eq(
    setRoutingTag("- [ ] #task/learning #gcal/growth 영어 🆔 x1", "#gcal/Work", G),
    "- [ ] #task/learning #gcal/Work 영어 🆔 x1",
    "기존 태그는 그 자리에서 교체(하위태그 globalFilter)"
  );
  eq(
    setRoutingTag("- [ ] #task #gcal/A 일 #gcal/B 📅 2026-12-20", "#gcal/C", G),
    "- [ ] #task #gcal/C 일 📅 2026-12-20",
    "태그가 둘이면 첫 자리만 남기고 나머지는 지운다"
  );
  eq(
    setRoutingTag("- [ ] #task #gcal/Growth 책 정리 📅 2026-12-20", null, G),
    "- [ ] #task 책 정리 📅 2026-12-20",
    "null → 떼기"
  );
  eq(setRoutingTag("- [ ] #task 책 정리", null, G), "- [ ] #task 책 정리", "뗄 게 없으면 그대로");
  eq(
    setRoutingTag("- [ ] 책 정리 📅 2026-12-20", "#gcal/Growth", ""),
    "- [ ] 책 정리 #gcal/Growth 📅 2026-12-20",
    "globalFilter 없음 → 첫 이모지 필드 앞"
  );
  eq(
    setRoutingTag("- [ ] #task 끝에 붙는 일 #gcal/Growth", "#gcal/Work", G),
    "- [ ] #task 끝에 붙는 일 #gcal/Work",
    "줄 끝 태그도 교체"
  );
}

// ── inboxCandidate · virtualizeInbox ───────────────────────────────────────
{
  const s = S();
  ok(inboxCandidate(vt("- [ ] #task 안과"), s), "📅 없는 미완료");
  ok(inboxCandidate(vt("- [ ] #task 일기 ⏰ 21:00-22:00 🔁 every day 🆔 sIrT4t"), s), "🔁 · ⏰ 포함");
  ok(inboxCandidate(vt("- [ ] #task 시작만 🛫 2026-12-01"), s), "🛫 만 있음");
  ok(!inboxCandidate(vt("- [ ] #task 마감 📅 2026-12-20"), s), "📅 있음 → 아님");
  ok(!inboxCandidate(vt("- [ ] #task 깨진 📅 2026-02-31"), s), "깨진 📅 도 날짜를 적으려던 것 → 아님");
  ok(!inboxCandidate(vt("- [x] #task 끝남"), s), "완료 → 아님");
  ok(!inboxCandidate(vt("- [-] #task 취소"), s), "취소 → 아님");
  ok(!inboxCandidate(vt("- [b] #task 북마크"), s), "북마크 → 아님");
  ok(inboxCandidate(vt("- [/] #task 진행 중"), s), "진행 중 [/] → 올림");
  ok(!inboxCandidate(vt("- [ ] #task"), s), "제목 없음 → 아님");
  ok(!inboxCandidate(vt("- [ ] #task #gcal/Growth"), s), "라우팅 태그만 → 제목 없음");
  ok(!inboxCandidate(vt("- [ ] #task 템플릿", "Template/Milestone.md"), s), "Template/ 제외");
  ok(
    !inboxCandidate(vt("- [ ] #task 템플릿", "Template/Milestone.md"), S({ inboxExcludeFolders: ["Template"] })),
    "끝 / 없이 적어도 같다"
  );
  ok(inboxCandidate(vt("- [ ] #task 이름만 비슷", "Templates/x.md"), s), "접두사가 폴더 경계를 넘지 않는다");

  const t = vt("- [ ] #task 시작만 🛫 2026-12-01 🆔 a1");
  virtualizeInbox(t, s, "2026-12-13");
  eq([t.inbox, t.due, t.start], [true, "2026-12-13", undefined], "가상 마감 = 오늘, 🛫 무시");
  eq(targetCalendar(t, s), { id: "cal-inbox", name: "Inbox" }, "Inbox task → Inbox 캘린더");
  virtualizeInbox(t, s, "2026-12-13");
  eq(t.inbox, true, "다시 불러도 유지(판정은 raw 로)");

  const off = vt("- [ ] #task 안과");
  virtualizeInbox(off, S({ inboxCalendarId: "" }), "2026-12-13");
  eq([off.inbox, off.due], [undefined, undefined], "기능 꺼짐 → 손대지 않음");

  const dated = vt("- [ ] #task #gcal/Growth 마감 📅 2026-12-20");
  dated.inbox = true;
  virtualizeInbox(dated, s, "2026-12-13");
  eq([dated.inbox, dated.due], [undefined, "2026-12-20"], "📅 생김 → 표시 뗌");
  eq(targetCalendar(dated, s), { id: "cal-g", name: "Growth" }, "졸업 → #gcal/ 라우팅");
}

// ── Inbox 캘린더가 다른 역할과 겹침 ──────────────────────────────────────────
{
  const same = S({ inboxCalendarId: "cal-p" });
  const t = vt("- [ ] #task 안과");
  virtualizeInbox(t, same, "2026-12-13");
  eq(t.inbox, undefined, "Inbox = 기본 캘린더 → 꺼진 것으로 동작");
  const ruled = S({ rules: [{ tag: "In", calendarId: "cal-inbox", calendarName: "Inbox" }] });
  virtualizeInbox(t, ruled, "2026-12-13");
  eq(t.inbox, undefined, "Inbox = 보정 규칙 대상 → 꺼짐");
  const tagged = vt("- [ ] #task #gcal/Inbox 마감 📅 2026-12-20");
  eq(targetCalendar(tagged, S()), { id: "cal-p", name: "Personal" }, "📅 있는 task 가 #gcal/Inbox → 기본 캘린더로");
}

// ── calendarTagFor ─────────────────────────────────────────────────────────
{
  const s = S({ rules: [{ tag: "Me", calendarId: "cal-x", calendarName: "개인 일정" }] });
  eq(calendarTagFor("cal-g", s), "#gcal/Growth", "이름 그대로");
  eq(calendarTagFor("cal-p", s), null, "기본 캘린더 → 태그 뗌");
  eq(calendarTagFor("cal-x", s), "#gcal/Me", "보정 규칙이 이긴다");
  eq(calendarTagFor("cal-h", s), undefined, "공백 있는 이름 → 표현 불가");
  eq(calendarTagFor("cal-??", s), undefined, "모르는 캘린더 → 표현 불가");
}

// ── blockTaskId ────────────────────────────────────────────────────────────
{
  const block = "— tasks-gcal-sync —\n📁 ob_Moon_P\n🆔 ab12cd\n🔗 obsidian://open?vault=ob_Moon_P";
  eq(blockTaskId(block, "ob_Moon_P"), "ab12cd", "우리 블록");
  eq(blockTaskId("메모 한 줄\n\n" + block, "ob_Moon_P"), "ab12cd", "위에 사용자 메모가 있어도");
  eq(blockTaskId(block, "ob_Moon"), null, "다른 볼트 → null");
  eq(blockTaskId("📁 ob_Moon_P\n🆔 ab12cd", "ob_Moon_P"), null, "마커 없음 → null");
  eq(blockTaskId(undefined, "ob_Moon_P"), null, "설명 없음");
  eq(blockTaskId(block.replace("\r", "").split("\n").join("\r\n"), "ob_Moon_P"), "ab12cd", "CRLF 로 복사돼도");
}

// ── 미리보기 ────────────────────────────────────────────────────────────────
{
  const s = S({ inboxCalendarId: "", inboxCalendarName: "" });
  const tasks = [
    vt("- [ ] #task 안과 🆔 iaj5uC", "Inbox/Temp.md", 11),
    vt("- [ ] #task 보컬 | 학원", "Inbox/Temp.md", 15),
    vt("- [ ] #task 일기 🔁 every day", "Area/Living.md", 48),
    vt("- [ ] #task", "부동산.md", 146),
    vt("- [ ] #task 템플릿 줄", "Template/M.md", 43),
    vt("- [ ] #task 마감 📅 2026-12-20", "a.md", 0),
  ];
  const text = inboxPreviewText(tasks, s, "2026-12-13 10:00");
  ok(text.includes("**아직 안 고름(꺼짐)**"), "꺼진 상태로도 돈다");
  ok(text.includes("올라갈 줄: **3** (🆔 있음 1 · 🆔 새로 씀 2)"), "개수");
  ok(text.includes("| `Inbox/Temp.md:12` | 안과 | iaj5uC |"), "줄번호는 1부터");
  ok(text.includes("보컬 \\| 학원"), "표 구분자 이스케이프");
  ok(text.includes("| 일기 🔁 | 새로 씀 |"), "🔁 표시");
  ok(!text.includes("템플릿 줄") && !text.includes("마감"), "제외 · 📅 있는 줄은 없음");
  eq(inboxPreviewPath(S()), "Logs/GCal Inbox 미리보기.md", "로그 폴더에 둔다");
}

// ── decide: 삭제 유예(hold-move-check) ─────────────────────────────────────
{
  const base: DecideInput = {
    rec: { eventId: "e", calendarId: "c", due: "2026-08-06", start: "2026-08-06", done: false, title: "t" },
    task: {
      kind: "ok",
      local: { due: "2026-08-06", start: "2026-08-06", time: "", done: false, title: "t", hasStart: false, multiDay: false },
    },
    evCancelled: true,
    guards: { duplicateId: false, adopted: false, holdWrites: false, vaultUnsettled: false, coldHold: false, remoteReadOnly: false },
    now: 0,
    uncheckHoldMs: 60_000,
    conflictRetryMs: 15_000,
    force: false,
    conflictHoldMaxMs: 900_000,
  };
  eq(decideReconcile(base), { kind: "unschedule" }, "유예 입력 없음 → 옛 동작(즉시 미일정화)");
  eq(
    decideReconcile({ ...base, cancelHeldForMs: 0, cancelGraceMs: 600_000 }),
    { kind: "skip", reason: "hold-move-check", retryAfterMs: 602_000, cancelSeen: "set" },
    "처음 본 삭제 → 보류 + 시계 시작"
  );
  eq(
    decideReconcile({ ...base, cancelHeldForMs: 300_000, cancelGraceMs: 600_000 }),
    { kind: "skip", reason: "hold-move-check", retryAfterMs: 302_000, cancelSeen: undefined },
    "유예 중 → 보류(시계는 그대로)"
  );
  eq(
    decideReconcile({ ...base, cancelHeldForMs: 600_000, cancelGraceMs: 600_000 }),
    { kind: "unschedule" },
    "유예 끝 → 미일정화"
  );
  eq(
    decideReconcile({
      ...base,
      cancelHeldForMs: 700_000,
      cancelGraceMs: 600_000,
      guards: { ...base.guards, vaultUnsettled: true },
    }),
    { kind: "skip", reason: "hold-unschedule" },
    "유예 끝이어도 파괴 가드는 그대로"
  );
  eq(
    decideReconcile({
      ...base,
      cancelHeldForMs: 0,
      cancelGraceMs: 600_000,
      task: { kind: "ok", local: { ...(base.task as any).local, done: true } },
    }),
    { kind: "drop-record" },
    "완료 줄은 유예 없이 drop-record(📅 는 기록)"
  );
}

// ── 사본 찾을 캘린더 · 보류 종류 ────────────────────────────────────────────
{
  const s = S({
    calendars: [
      { id: "cal-p", name: "Personal" },
      { id: "cal-g", name: "Growth" },
      { id: "cal-h", name: "Holidays in South Korea", readOnly: true },
      { id: "cal-old", name: "옛 목록(권한 모름)" },
    ],
  });
  const puller: any = { knownCalendarIds: () => ["cal-p", "cal-h", "cal-legacy"] };
  eq(
    searchCalendars({ settings: s, puller }).sort(),
    ["cal-g", "cal-inbox", "cal-legacy", "cal-old", "cal-p"],
    "읽기 전용만 빼고 record·목록·Inbox 전부(권한 모르는 캘린더는 훑는다)"
  );
  eq([...RECHECK_REMOTE_HOLDS].sort(), ["hold-conflict", "hold-move-check", "hold-unschedule"], "원격 재관측 보류");
  eq([...RETRYING_HOLDS].sort(), ["hold-conflict", "hold-move-check"], "HOLD 로 적는 보류");
}

// ── TaskWriter: 쓰기 뒤 훅이 가상 마감을 다시 씌운다 ─────────────────────────
(async () => {
  const store: Record<string, string> = { "n.md": "- [ ] #task 책 정리\n- [ ] #task 다른 일" };
  const app: any = {
    vault: {
      getAbstractFileByPath: (p: string) => {
        if (!(p in store)) return null;
        const f = new TFile();
        f.path = p;
        return f;
      },
      process: async (file: TFile, fn: (d: string) => string) => (store[file.path] = fn(store[file.path])),
    },
  };
  const s = S();
  const w = new TaskWriter(app, () => "#task");
  const t = vt("- [ ] #task 책 정리", "n.md", 0);
  virtualizeInbox(t, s, "2026-12-13");

  w.setRefreshHook(undefined);
  await w.ensureId(t, "ab12cd");
  eq(t.due, undefined, "훅 없음: refresh 가 가상 마감을 지운다(그래서 훅이 필요하다)");

  w.setRefreshHook((x) => virtualizeInbox(x, s, "2026-12-13"));
  virtualizeInbox(t, s, "2026-12-13");
  await w.setRoutingTag(t, "#gcal/Growth");
  eq([t.inbox, t.due, t.tags], [true, "2026-12-13", ["#task", "#gcal/Growth"]], "훅: 태그를 써도 Inbox 유지");
  eq(store["n.md"].split("\n")[0], "- [ ] #task #gcal/Growth 책 정리 🆔 ab12cd", "줄: 태그만 바뀜");

  await w.setDue(t, "2026-12-20");
  eq([t.inbox, t.due], [undefined, "2026-12-20"], "훅: 📅 가 생기면 Inbox 졸업");

  await w.removeDue(t);
  eq([t.inbox, t.due, t.id], [true, "2026-12-13", "ab12cd"], "removeDue: 📅 만 떼고 🆔 는 남긴다 → 다시 Inbox");
  eq(store["n.md"].split("\n")[0], "- [ ] #task #gcal/Growth 책 정리 🆔 ab12cd", "줄: 📅 만 빠짐");
  eq(store["n.md"].split("\n")[1], "- [ ] #task 다른 일", "다른 줄은 그대로");

  done();
})();
