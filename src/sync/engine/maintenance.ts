/**
 * 사람이 명령으로 부르는 일괄 작업 — 설명 백필 · 중복 이벤트 정리. SyncEngine 에서 그대로 옮겼다(0.12.7).
 */
import { CalendarClient, GCalEvent } from "../../gcal/CalendarClient";
import { TaskRepository, VaultTask } from "../../data/TaskRepository";
import { PluginSettings, resolveCalendar } from "../../settings/Settings";
import { PersistedState } from "../StateStore";
import { CodecCtx } from "../codec/ctx";
import { mergeDescription, titleBase } from "../codec/presentation";
import { isOurs, recordFromEvent } from "../codec/stamp";
import { spanStart } from "../codec/timeMapping";

export interface MaintenanceDeps {
  settings: PluginSettings;
  codec: CodecCtx;
  state: PersistedState;
  client: CalendarClient;
  repo: TaskRepository;
  saveState: () => Promise<void>;
}

/**
 * 기존 모든 record 의 이벤트 설명 블록을 지금 노트 기준으로 다시 쓴다 — 🆔 · 딥링크 · 노트 맥락.
 *
 * 0.15.0 부터 노트에서 task 를 찾아 함께 넘긴다. 예전엔 task 없이 써서 🔗 딥링크가 빠졌다.
 * 맥락은 바뀌어도 push 하지 않으므로(얹히기, src/data/taskContext.ts) 낡은 맥락을 당장
 * 맞추는 길이 이 명령이다. 결과가 지금 설명과 같으면 PATCH 를 건너뛴다(GET 은 든다).
 */
export async function backfillDescriptions(
  d: MaintenanceDeps
): Promise<{ ok: number; fail: number }> {
  let ok = 0;
  let fail = 0;
  const byId = new Map<string, VaultTask>();
  try {
    for (const t of await d.repo.getTasks()) if (t.id && !byId.has(t.id)) byId.set(t.id, t);
  } catch (e) {
    // 노트를 못 읽어도 🆔 백필은 할 수 있다 — task 없이(예전 동작) 진행한다.
    console.warn("[tasks-gcal-sync] 설명 갱신: task 수집 실패(🆔 만 기록):", e);
  }
  for (const id of Object.keys(d.state.records)) {
    const rec = d.state.records[id];
    try {
      // 설명을 다시 쓰는 명령이므로 현재 값을 읽어 사용자 텍스트를 보존한다.
      const cur = await d.client.getEvent(rec.calendarId, rec.eventId);
      const next = mergeDescription(d.codec, cur.description ?? "", id, byId.get(id));
      if (next !== (cur.description ?? "")) {
        await d.client.patchEvent(rec.calendarId, rec.eventId, { description: next });
      }
      ok++;
    } catch (e) {
      console.warn("[tasks-gcal-sync] 백필 실패:", id, e);
      fail++;
    }
  }
  return { ok, fail };
}

/**
 * 이미 생긴 중복 이벤트 일괄 정리.
 * 모든 task를 GCal에서 tgsTaskId로 조회 → 같은 id 이벤트가 2개↑면 정본 1개만 남기고 삭제.
 * 정본은 현재 record의 eventId(있으면), 없으면 첫 번째.
 */
export async function cleanupDuplicates(
  d: MaintenanceDeps
): Promise<{ removed: number; checked: number }> {
  const tasks = await d.repo.getTasks();
  let removed = 0;
  let checked = 0;
  for (const t of tasks) {
    if (!t.id || !t.due) continue;
    const target = resolveCalendar(t.tags, d.settings);
    if (!target) continue;
    let evs: GCalEvent[];
    try {
      // 다른 볼트의 이벤트는 "중복"이 아니다 — 지우면 남의 일정을 없앤다.
      evs = (await d.client.findByTaskId(target.id, t.id)).filter((e) =>
        isOurs(d.codec, e)
      );
    } catch (e) {
      console.warn("[tasks-gcal-sync] 중복 조회 실패:", t.id, e);
      continue;
    }
    checked++;
    if (evs.length <= 1) continue;
    const rec = d.state.records[t.id];
    const keepId =
      rec && evs.some((e) => e.id === rec.eventId) ? rec.eventId : evs[0].id!;
    const keepEv = evs.find((e) => e.id === keepId);
    for (const e of evs) {
      if (e.id === keepId) continue;
      try {
        await d.client.deleteEvent(target.id, e.id!);
        removed++;
      } catch (err) {
        console.warn("[tasks-gcal-sync] 중복 삭제 실패:", e.id, err);
      }
    }
    d.state.records[t.id] = keepEv
      ? recordFromEvent(keepEv, target.id, t)
      : {
          eventId: keepId,
          calendarId: target.id,
          due: t.due,
          start: spanStart(t),
          done: t.checked,
          title: titleBase(t),
          gcalUpdated: undefined,
        };
  }
  await d.saveState();
  return { removed, checked };
}
