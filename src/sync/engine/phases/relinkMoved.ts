/**
 * ---- 1-a) 사라진 이벤트 → 다른 캘린더로 **옮겨진** 것인가 (0.14.0) ----
 *
 * 이전에는 이벤트가 원래 캘린더에서 사라지면(`cancelled`) 곧바로 미일정화(📅 · 🆔 제거)로 갔다.
 * 그런데 GCal 에서 일정을 다른 캘린더로 옮기면 원래 캘린더에는 **똑같이 `cancelled` 로 보인다.**
 * 사람이 카테고리를 바꿨을 뿐인데 노트의 날짜가 사라지는 구멍이었다.
 *
 * 그래서 미일정화 전에 사본을 찾는다(puller.findCopies). 찾으면:
 *   1. **노트부터 고친다** — 옮겨 간 캘린더에 맞게 `#gcal/` 태그를 바꾸거나 뗀다.
 *      📥 Inbox 와 드나들었으면 📅 도 맞춘다(Inbox ⇔ 📅 없음):
 *        · Inbox → 카테고리: 📅 = 사본의 날짜(옮기는 순간 그 날짜가 확정된 것으로 본다)
 *        · 카테고리 → Inbox: 📅 를 뗀다(🆔 는 남긴다)
 *   2. 사본에 privateProps 를 **record 스냅샷으로** 다시 심는다 — 사본을 만들며 날짜·제목도
 *      바꿨다면 이어지는 병합이 그것을 사람 편집으로 정확히 잡는다.
 *   3. record 를 사본으로 옮긴다(eventId · calendarId).
 * 노트 쓰기가 실패하면(줄이 그 사이 바뀜 등) 원격에도 쓰지 않고 다음 run 에 다시 한다 —
 * 노트 태그가 옛 캘린더를 가리킨 채 record 만 옮겨 두면 다음 push 가 일정을 되돌려 보낸다.
 */
import { GCalEvent, PreconditionFailedError } from "../../../gcal/CalendarClient";
import { VaultTask, taskWhere } from "../../../data/TaskRepository";
import { resolveCalendar } from "../../../settings/Settings";
import { SyncRecord } from "../../StateStore";
import { calendarTagFor, inboxEnabled, isInboxCalendar } from "../../inbox";
import { privatePropsFromRecord } from "../../codec/stamp";
import { titleBase } from "../../codec/presentation";
import { eventDueDate } from "../../codec/timeMapping";
import { calName } from "../logText";
import { errMsg } from "../../../util/errors";
import { RunContext } from "./context";

export type RelinkOutcome =
  /** 사본으로 옮겼다 — 이어서 그 사본(`ev`)으로 평소처럼 병합한다. */
  | { kind: "relinked"; ev: GCalEvent }
  /** 모든 캘린더를 읽었고 사본이 없다 — 유예 뒤 미일정화 경로로 간다. */
  | { kind: "none" }
  /** 판단할 수 없다(어느 캘린더를 못 읽음 · 노트/원격 쓰기 실패) — 이번 run 은 손대지 않는다. */
  | { kind: "unknown"; why: string };

/**
 * 사본을 찾을 캘린더 — record 가 있는 곳 · 캘린더 목록 · Inbox.
 * 읽기 전용(공휴일 등)은 뺀다 — 우리가 일정을 둘 수 없으니 사본도 거기 있을 수 없다.
 */
export function searchCalendars(ctx: Pick<RunContext, "settings" | "puller">): string[] {
  const s = ctx.settings;
  const ro = new Set(s.calendars.filter((c) => c.readOnly).map((c) => c.id));
  const ids = new Set<string>(ctx.puller.knownCalendarIds());
  for (const c of s.calendars) if (c.id) ids.add(c.id);
  if (inboxEnabled(s)) ids.add(s.inboxCalendarId);
  return [...ids].filter((c) => !ro.has(c));
}

export async function relinkMoved(
  ctx: RunContext,
  id: string,
  rec: SyncRecord,
  task: VaultTask
): Promise<RelinkOutcome> {
  const { copies, complete } = await ctx.puller.findCopies(id, searchCalendars(ctx), {
    calendarId: rec.calendarId,
    eventId: rec.eventId,
  });
  if (!copies.length) {
    return complete ? { kind: "none" } : { kind: "unknown", why: "사본 조회 중 읽지 못한 캘린더가 있음" };
  }
  // 둘 이상이면 가장 최근 것이 사람의 마지막 의도다. 나머지는 지우지 않는다 — 사람이 만든 일정이다.
  copies.sort((a, b) => (b.ev.updated ?? "").localeCompare(a.ev.updated ?? ""));
  const { calendarId: to, ev: copy } = copies[0];
  const s = ctx.settings;
  const from = rec.calendarId;
  const notes: string[] = [];

  // ── 1) 노트 ──
  try {
    if (isInboxCalendar(to, s)) {
      if (!task.inbox && task.due) {
        await ctx.writer.removeDue(task);
        notes.push("📅 뗌(Inbox 로 옮겨짐)");
      }
    } else {
      if (resolveCalendar(task.tags, s)?.id !== to) {
        const tag = calendarTagFor(to, s);
        if (tag === undefined) {
          notes.push(`⚠ 태그로 표현할 수 없는 캘린더(${calName(s, to)}) — 태그 유지`);
        } else {
          await ctx.writer.setRoutingTag(task, tag);
          notes.push(tag === null ? "#gcal/ 뗌(기본 캘린더)" : `태그 ${tag}`);
        }
      }
      if (task.inbox) {
        const due = eventDueDate(copy);
        if (!due) return { kind: "unknown", why: "사본의 날짜를 읽지 못함" };
        await ctx.writer.setDue(task, due);
        notes.push(`📅 ${due}(Inbox 에서 옮겨짐)`);
      }
    }
  } catch (e) {
    return { kind: "unknown", why: `노트 쓰기 실패 → 다음 run 에 다시: ${errMsg(e)}` };
  }

  // ── 2) 원격: 사본에 표식을 다시 심는다 ──
  let patched: GCalEvent;
  try {
    patched = await ctx.client.patchEvent(
      to,
      copy.id!,
      { extendedProperties: { private: privatePropsFromRecord(ctx.codec, id, rec) } },
      copy.etag
    );
  } catch (e) {
    const why =
      e instanceof PreconditionFailedError
        ? "사본이 그 사이 또 바뀜(412) → 다음 run 에 다시"
        : `사본에 표식 재삽입 실패: ${errMsg(e)}`;
    return { kind: "unknown", why };
  }

  // ── 3) record 를 사본으로 ──
  rec.eventId = copy.id!;
  rec.calendarId = to;
  // 다음 병합이 사본의 현재 값을 "원격 변경" 으로 읽게 한다 — 스냅샷과 같으면 아무 일도 없다.
  delete rec.gcalUpdated;
  delete rec.cancelSeenAt;
  delete rec.recheckRemote;
  if (notes.some((n) => !n.startsWith("⚠"))) ctx.result.pulled++;
  ctx.result.entries.push({
    action: "RELINK",
    id,
    title: titleBase(task),
    calendar: calName(s, to),
    eventId: copy.id,
    where: taskWhere(task),
    detail:
      `GCal 에서 다른 캘린더로 옮겨짐: ${calName(s, from)} → ${calName(s, to)} ` +
      `(사본 회수 — ${copy.extendedProperties?.private?.tgsTaskId ? "tgsTaskId" : "설명 🆔"} 매칭` +
      `${copies.length > 1 ? ` · 사본 ${copies.length}개 중 최신` : ""}) · 표식 재삽입` +
      (notes.length ? ` · 노트: ${notes.join(", ")}` : ""),
  });
  return { kind: "relinked", ev: patched };
}
