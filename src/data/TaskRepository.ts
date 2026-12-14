import { App, CachedMetadata, TFile } from "obsidian";
import { ParsedTask, parseTaskLine } from "../shared/tasks/TaskLine";
import { TaskContext, taskContext } from "./taskContext";

export interface VaultTask extends ParsedTask {
  path: string;
  line: number; // 0-based
  raw: string; // 원본 줄 (drift 가드 비교용)
  /**
   * 📥 Inbox task — 줄에는 📅 가 없고, 동기화 동안만 `due = 오늘` 로 **가상 마감**을 쓴다.
   * 판정·설정은 src/sync/inbox.ts 한 곳에서만 한다(virtualizeInbox). 줄에 쓰는 일은 없다.
   */
  inbox?: boolean;
  /** 노트 맥락(노트 이름 · 위 제목 · 부모 · 하위) — 설명 블록에 얹어 싣는다. src/data/taskContext.ts */
  ctx?: TaskContext;
}

/**
 * 볼트 전체에서 globalFilter에 걸리는 task 줄을 수집.
 * metadataCache 로 **파일을 열기 전에** 두 번 거른다 — 체크박스가 있는가(listItems),
 * globalFilter 태그가 있는가(tags). 통과한 파일만 cachedRead 로 읽어 파싱한다.
 * Dataview 의존 없음 — 코어 metadataCache만 사용.
 */
export class TaskRepository {
  constructor(private app: App, private getGlobalFilter: () => string) {}

  /**
   * globalFilter 태그가 이 파일 어딘가에 색인돼 있는가 — **파일을 열기 전에** 판단한다.
   *
   * 이 검사가 없으면 체크박스가 하나라도 있는 모든 노트를 매 sync 마다 읽는다(주기 5분 +
   * 편집 디바운스). 대부분의 노트는 `#task` 가 없는 일반 체크리스트다.
   *
   * `#task/sheet` 같은 하위태그도 대상이므로 `startsWith` 로 본다 —
   * `parseTaskLine` 이 `body.includes(filter)` 로 거르는 것과 같은 범위다.
   * globalFilter 가 비어 있으면(전체 대상) 이 검사는 통과시킨다.
   */
  private mayHaveTasks(cache: CachedMetadata, filter: string): boolean {
    if (!filter) return true;
    if (cache.tags?.some((t) => t.tag.startsWith(filter))) return true;
    // frontmatter 로 붙인 태그는 `#` 없이 저장된다.
    const bare = filter.startsWith("#") ? filter.slice(1) : filter;
    const fm = cache.frontmatter?.tags;
    const list = Array.isArray(fm) ? fm : typeof fm === "string" ? [fm] : [];
    return list.some((t) => typeof t === "string" && t.startsWith(bare));
  }

  async getTasks(): Promise<VaultTask[]> {
    const filter = this.getGlobalFilter();
    const out: VaultTask[] = [];
    const files = this.app.vault.getMarkdownFiles();

    for (const file of files) {
      const cache = this.app.metadataCache.getFileCache(file);
      const items = cache?.listItems;
      if (!items || !items.some((li) => li.task !== undefined)) continue;
      if (!this.mayHaveTasks(cache!, filter)) continue;

      let lines: string[] | null = null;
      for (const li of items) {
        if (li.task === undefined) continue;
        if (!lines) lines = (await this.app.vault.cachedRead(file)).split("\n");
        const lineNo = li.position.start.line;
        const line = lines[lineNo];
        if (line === undefined) continue;
        // CRLF 노트: split("\n") 뒤 줄 끝에 \r 가 남아 TASK_LINE_RE(`(.*)$`)가 매치하지 않았다 —
        // 그 노트의 task 가 📅 가 있어도 통째로 안 보였다(2026-12-14 ob_Moon 52줄 실측). raw 는 \r 없이
        // 들고, 쓸 때 TaskWriter.apply 가 그 줄의 원래 줄끝을 되붙인다.
        const raw = line.endsWith("\r") ? line.slice(0, -1) : line;
        const parsed = parseTaskLine(raw, filter);
        if (!parsed) continue;
        out.push({ ...parsed, path: file.path, line: lineNo, raw, ctx: taskContext(file.path, lines, cache!, lineNo) });
      }
    }
    return out;
  }

  getFile(path: string): TFile | null {
    const f = this.app.vault.getAbstractFileByPath(path);
    return f instanceof TFile ? f : null;
  }
}

/** 로그·콘솔에 싣는 task 위치 `경로:줄`(줄은 1부터). */
export function taskWhere(t: { path: string; line: number }): string {
  return `${t.path}:${t.line + 1}`;
}
