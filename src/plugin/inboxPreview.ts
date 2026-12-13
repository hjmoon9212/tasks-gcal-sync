/**
 * 「Inbox 미리보기」 — Inbox 를 켜기 전에 **무엇이 올라갈지** 보여 준다(0.14.0).
 *
 * 켜는 순간 첫 run 이 기존 📅 없는 task 를 전부 올리고, 🆔 가 없는 줄에는 🆔 를 쓴다. 그 전에
 * 목록을 한 번 보게 하려는 것이다. **노트에도 GCal 에도 쓰지 않는다** — 결과는 미리보기 노트
 * 한 장(로그 폴더)에만 쓴다. Inbox 캘린더를 아직 안 골랐어도 돈다.
 */
import { App, Notice, TFile, normalizePath } from "obsidian";
import { VaultTask, taskWhere } from "../data/TaskRepository";
import { PluginSettings } from "../settings/Settings";
import { inboxCandidate, inboxConflict } from "../sync/inbox";
import { titleBase } from "../sync/codec/presentation";

/** 미리보기 노트 본문. 순수 함수 — 테스트가 고정한다. */
export function inboxPreviewText(tasks: VaultTask[], s: PluginSettings, now: string): string {
  const picked = tasks.filter((t) => inboxCandidate(t, s));
  const newIds = picked.filter((t) => !t.id).length;
  const lines = [
    "# 📥 GCal Inbox 미리보기",
    "",
    `> ${now} 기준. Inbox 를 켜면 아래 줄이 Inbox 캘린더의 **오늘** 날짜에 올라갑니다. ` +
      "이 노트는 다시 실행하면 덮어씁니다.",
    "",
    `- Inbox 캘린더: ${s.inboxCalendarId ? s.inboxCalendarName || s.inboxCalendarId : "**아직 안 고름(꺼짐)**"}` +
      (inboxConflict(s) ? ` — ⚠ **${inboxConflict(s)} → 꺼진 것으로 동작합니다.** Inbox 전용 캘린더를 고르세요.` : ""),
    `- 제외 폴더: ${(s.inboxExcludeFolders ?? []).join(", ") || "(없음)"}`,
    `- 올라갈 줄: **${picked.length}** (🆔 있음 ${picked.length - newIds} · 🆔 새로 씀 ${newIds})`,
    "",
    "| 위치 | 제목 | 🆔 |",
    "|---|---|---|",
    ...picked.map(
      (t) =>
        `| \`${taskWhere(t)}\` | ${titleBase(t).replace(/\|/g, "\\|")}${t.recurrence ? " 🔁" : ""} | ${
          t.id ?? "새로 씀"
        } |`
    ),
  ];
  return lines.join("\n") + "\n";
}

export function inboxPreviewPath(s: PluginSettings): string {
  const dir = (s.syncLogPath || "Logs/x.md").split("/").slice(0, -1).join("/");
  return normalizePath(`${dir ? dir + "/" : ""}GCal Inbox 미리보기.md`);
}

export async function runInboxPreview(
  app: App,
  tasks: VaultTask[],
  s: PluginSettings,
  now: string
): Promise<void> {
  const path = inboxPreviewPath(s);
  const text = inboxPreviewText(tasks, s, now);
  const dir = path.split("/").slice(0, -1).join("/");
  if (dir && !(await app.vault.adapter.exists(dir))) await app.vault.createFolder(dir);
  const f = app.vault.getAbstractFileByPath(path);
  if (f instanceof TFile) await app.vault.modify(f, text);
  else await app.vault.create(path, text);
  const opened = app.vault.getAbstractFileByPath(path);
  if (opened instanceof TFile) await app.workspace.getLeaf(true).openFile(opened);
  new Notice(`Inbox 미리보기: ${tasks.filter((t) => inboxCandidate(t, s)).length}줄`);
}
