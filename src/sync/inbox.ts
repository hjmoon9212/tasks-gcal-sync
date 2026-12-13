/**
 * 📥 Inbox — **📅 없는 미완료 task** 를 Inbox 캘린더에 "오늘" 종일 이벤트로 올려 두는 규칙(0.14.0~).
 *
 * 목적: GCal 쪽(사람·Claude 커넥터)에서 날짜를 정하거나 카테고리 캘린더로 옮기면 그게 노트의
 * 📅 · `#gcal/` 로 돌아오게 하는 것. GCal 이벤트에는 날짜가 반드시 있어야 하므로 **오늘**을
 * 자리표시로 쓴다.
 *
 * 구현은 **가상 마감**이다: Inbox task 는 동기화 동안만 `due = 오늘` 인 task 로 취급한다. 그러면
 * 생성·조정·충돌 판정·푸시가 전부 기존 경로를 그대로 탄다 —
 *   - 날이 바뀜      → 노트(가상 due=오늘)만 바뀐 것 → 이벤트를 오늘로 옮기는 push
 *   - GCal 날짜 변경 → 원격만 바뀐 것 → `setDue` pull = **노트에 📅 가 처음 써진다** → Inbox 졸업
 *   - 완료           → 후보에서 빠짐 → 📅 없음(due-invalid) → 이벤트 삭제
 * 가상 값은 **노트에 쓰지 않는다** — writer 는 pull 이 정한 필드만 쓴다.
 *
 * ⛔ 판정은 줄 원문(raw)으로 한다. 가상화 뒤에는 `t.due` 가 오늘이라 그걸로는 못 가른다.
 * ⛔ 쓰기 뒤 TaskWriter.refresh 가 파싱 필드를 덮으므로 **쓰기마다 다시 가상화**해야 한다
 *    (TaskWriter.setRefreshHook) — 안 그러면 🆔 를 쓴 직후 due 가 사라져 이벤트를 못 만든다.
 */
import { VaultTask } from "../data/TaskRepository";
import { CalendarRef, PluginSettings, resolveCalendar } from "../settings/Settings";
import { NOTE_MARKER, titleBase } from "./codec/presentation";

const DUE_EMOJI = "📅";

/**
 * Inbox 가 켜졌는가. **기본 캘린더나 라우팅 규칙의 대상과 같으면 끈다** — 그러면 "📅 있는 task 의
 * 캘린더" 와 "Inbox" 가 구분되지 않아, Inbox 를 드나드는 판정(applyMerge 의 inboxMoved)이 매 run
 * 참이 되고 같은 이벤트를 끝없이 다시 올린다.
 */
export function inboxEnabled(s: PluginSettings): boolean {
  return !!s.inboxCalendarId && inboxConflict(s) === null;
}

/** Inbox 캘린더가 다른 역할과 겹치면 그 이유, 아니면 null. 설정 화면 · 미리보기가 보여 준다. */
export function inboxConflict(s: PluginSettings): string | null {
  if (!s.inboxCalendarId) return null;
  if (s.inboxCalendarId === s.defaultCalendarId) return "기본 캘린더와 같음";
  if (s.rules.some((r) => r.calendarId === s.inboxCalendarId)) return "보정 규칙의 대상과 같음";
  return null;
}

/** 이 캘린더가 Inbox 인가(기능이 꺼져 있으면 항상 false). */
export function isInboxCalendar(calendarId: string, s: PluginSettings): boolean {
  return inboxEnabled(s) && calendarId === s.inboxCalendarId;
}

/** 볼트 루트 기준 접두사로 제외 폴더를 본다. `Template` 와 `Template/` 를 같게 친다. */
function excluded(path: string, s: PluginSettings): boolean {
  return (s.inboxExcludeFolders ?? []).some((f) => {
    const p = f.trim().replace(/^\/+/, "");
    if (!p) return false;
    const dir = p.endsWith("/") ? p : p + "/";
    return path.startsWith(dir);
  });
}

/**
 * Inbox 에 올릴 줄인가 — **기능이 켜졌는지는 보지 않는다**(미리보기가 켜기 전에 쓴다).
 *
 *  - 미완료(`[ ]` 등). 완료(`[x]`)·취소(`[-]`)·북마크(`[b]`)는 아니다.
 *  - 줄에 📅 가 **아예 없다.** 형식이 깨진 📅 는 사람이 날짜를 적으려던 것이라 Inbox 가 아니다.
 *  - 제외 폴더(기본 `Template/`) 밖.
 *  - 제목이 있다 — `- [ ] #task` 만 있는 자리표시 줄은 제목 없는 이벤트가 된다.
 * 🛫 · ⏳ · ⏰ · 🔁 가 있어도 된다.
 */
export function inboxCandidate(t: VaultTask, s: PluginSettings): boolean {
  if (t.checked) return false;
  if (t.statusChar === "-") return false;
  // `[b]` 북마크 — 할 일이 아니라 참고 표시다(gcal-calendar-view 도 bookmark 로 따로 그린다)
  if (t.statusChar === "b") return false;
  if (t.raw.includes(DUE_EMOJI)) return false;
  if (excluded(t.path, s)) return false;
  return titleBase(t) !== "";
}

/**
 * Inbox task 면 가상 마감을 씌운다(`due = today`, 🛫 무시), 아니면 표시를 뗀다.
 *
 * 🛫 를 무시하는 이유: 🛫 가 오늘보다 뒤면 "시작 > 마감" 인 이벤트가 되고, 앞이면 오늘까지
 * 여러 날 블록이 된다 — 어느 쪽도 "아직 날짜 없음" 이 아니다. 줄의 🛫 는 그대로 남고,
 * 📅 가 생겨 Inbox 를 졸업하면 refresh 가 다시 읽어 온다.
 */
export function virtualizeInbox(t: VaultTask, s: PluginSettings, today: string): void {
  if (inboxEnabled(s) && inboxCandidate(t, s)) {
    t.inbox = true;
    t.due = today;
    t.start = undefined;
  } else if (t.inbox) {
    delete t.inbox;
  }
}

/** 이 task 의 이벤트가 있어야 할 캘린더 — Inbox task 면 Inbox, 아니면 `#gcal/` 라우팅. */
export function targetCalendar(t: VaultTask, s: PluginSettings): CalendarRef | null {
  if (t.inbox && inboxEnabled(s)) {
    return { id: s.inboxCalendarId, name: s.inboxCalendarName };
  }
  const cal = resolveCalendar(t.tags, s);
  // 📅 있는 task 가 `#gcal/Inbox` 처럼 Inbox 로 라우팅되면 기본 캘린더로 보낸다 — Inbox 는
  // "📅 없음" 의 자리라, 거기 두면 드나듦 판정이 매 run 참이 된다(위 inboxEnabled 와 같은 이유).
  if (cal && isInboxCalendar(cal.id, s) && s.defaultCalendarId) {
    return { id: s.defaultCalendarId, name: s.defaultCalendarName };
  }
  return cal;
}

/** 태그로 쓸 수 있는 이름 — TaskLine 의 태그 정규식(`#[A-Za-z0-9_/\-가-힣]+`)과 같은 범위. */
const TAG_NAME_RE = /^[A-Za-z0-9_\-가-힣]+$/;

/**
 * 캘린더 → 그 캘린더로 라우팅되는 `#gcal/` 태그. `resolveCalendar` 의 역방향이다.
 *
 *  - 보정 규칙(`rules`)에 그 캘린더가 있으면 그 규칙의 태그.
 *  - 기본 캘린더면 **null** = 태그를 뗀다(태그 없음이 곧 기본 캘린더).
 *  - 아니면 캘린더 이름. 이름에 공백 등 태그에 못 쓰는 글자가 있으면 **undefined** = 표현 불가.
 */
export function calendarTagFor(
  calendarId: string,
  s: PluginSettings
): string | null | undefined {
  const rule = s.rules.find((r) => r.calendarId === calendarId && r.tag);
  if (rule) {
    const name = rule.tag.startsWith("#gcal/") ? rule.tag.slice(6) : rule.tag;
    return TAG_NAME_RE.test(name) ? `#gcal/${name}` : undefined;
  }
  if (calendarId === s.defaultCalendarId) return null;
  const cal = s.calendars.find((c) => c.id === calendarId);
  if (!cal || !TAG_NAME_RE.test(cal.name)) return undefined;
  return `#gcal/${cal.name}`;
}

/**
 * 설명의 우리 블록(`— tasks-gcal-sync —` / `📁 볼트` / `🆔 id`)에서 🆔 를 읽는다.
 *
 * GCal 쪽에서 일정을 **새로 만들어 옮기면**(Claude 커넥터에는 move 가 없다 — 생성 + 삭제)
 * privateProps(`tgsTaskId` 등)는 사라지고 **설명만 복사된다.** 그때 task 와 일정을 잇는
 * 유일한 끈이 이것이다. `📁` 이 이 볼트가 아니면 null — 남의 볼트 일정을 회수하면 안 된다.
 */
export function blockTaskId(description: string | undefined, vault: string): string | null {
  if (!description) return null;
  const lines = description.split("\n").map((l) => l.trim());
  const i = lines.indexOf(NOTE_MARKER);
  if (i < 0) return null;
  let v: string | undefined;
  let id: string | undefined;
  for (const l of lines.slice(i + 1)) {
    const fm = l.match(/^📁\s*(.+)$/u);
    if (fm && v === undefined) v = fm[1].trim();
    const im = l.match(/^🆔\s*([A-Za-z0-9]+)\s*$/u);
    if (im && id === undefined) id = im[1];
  }
  if (!id || v !== vault) return null;
  return id;
}
