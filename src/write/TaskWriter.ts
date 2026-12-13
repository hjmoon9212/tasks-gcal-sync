import { App, TFile } from "obsidian";
import { VaultTask } from "../data/TaskRepository";
import * as TaskLine from "../shared/tasks/TaskLine";
import { setRoutingTag } from "./routingTag";

export class TaskLineDriftError extends Error {
  constructor(path: string, line: number) {
    super(`Task line drift at ${path}:${line + 1} — skip write`);
    this.name = "TaskLineDriftError";
  }
}

/**
 * 파일 쓰기 담당. vault.process로 원자적 read-modify-write를 하고,
 * 저장 직전 대상 줄이 기대한 원문(raw)과 같은지 재검증(Obsidian Sync 경합 가드).
 * 어긋나면 절대 쓰지 않고 throw → 호출자가 skip.
 */
export class TaskWriter {
  /** 우리가 방금 쓴 파일 (vault.on("modify") 자기 에코 억제용). path → 쓴 시각(ms) */
  private readonly recentWrites = new Map<string, number>();

  constructor(private app: App, private getGlobalFilter: () => string) {}

  /** windowMs 안에 우리가 쓴 파일이면 true. 지난 항목은 조회 시 정리한다. */
  wroteRecently(path: string, windowMs: number): boolean {
    const t = this.recentWrites.get(path);
    if (t === undefined) return false;
    if (Date.now() - t > windowMs) {
      this.recentWrites.delete(path);
      return false;
    }
    return true;
  }

  private async apply(
    task: VaultTask,
    transform: (raw: string) => string
  ): Promise<string> {
    const file = this.app.vault.getAbstractFileByPath(task.path);
    if (!(file instanceof TFile)) throw new Error(`File not found: ${task.path}`);

    let updated = "";
    await this.app.vault.process(file, (data) => {
      const lines = data.split("\n");
      const line = lines[task.line];
      // CRLF 노트: raw 는 \r 없이 들고 있다(TaskRepository) — 비교는 \r 를 떼고, 쓸 때는 되붙여
      // 그 줄의 줄끝을 바꾸지 않는다(한 파일에 LF·CRLF 가 섞이지 않게).
      const cr = line !== undefined && line.endsWith("\r");
      const current = cr ? line.slice(0, -1) : line;
      if (current !== task.raw) {
        throw new TaskLineDriftError(task.path, task.line);
      }
      updated = transform(current);
      lines[task.line] = cr ? updated + "\r" : updated;
      return lines.join("\n");
    });
    task.raw = updated; // 캐시 동기화
    this.recentWrites.set(task.path, Date.now());
    this.refresh(task, updated);
    return updated;
  }

  /**
   * 쓰기 후 인메모리 task의 파싱 필드(due/start/checked/title…)를 새 원문에 맞춘다.
   * 이게 없으면 같은 sync run 안에서 이어지는 push가 낡은 값을 올린다
   * (예: GCal 날짜를 pull로 반영한 직후 Obsidian 변경분을 push할 때).
   * 파싱이 안 되는 결과면 그대로 둔다.
   */
  private refresh(task: VaultTask, updated: string): void {
    const parsed = TaskLine.parseTaskLine(updated, this.getGlobalFilter());
    if (parsed) Object.assign(task, parsed);
    this.refreshHook?.(task);
  }

  /**
   * refresh 뒤에 부르는 훅 — 📥 Inbox 의 **가상 마감을 다시 씌우는** 용도(0.14.0~).
   * refresh 가 파싱 필드를 통째로 덮어 `due` 가 줄의 값(없음)으로 돌아가기 때문이다.
   * 엔진이 run 마다 건다 → SyncEngine.run · src/sync/inbox.ts
   */
  private refreshHook?: (task: VaultTask) => void;

  setRefreshHook(hook: ((task: VaultTask) => void) | undefined): void {
    this.refreshHook = hook;
  }

  /** `#gcal/` 라우팅 태그 교체(null = 떼기). GCal 에서 캘린더를 옮긴 것을 노트에 돌려준다. */
  setRoutingTag(task: VaultTask, tag: string | null): Promise<string> {
    return this.apply(task, (raw) => setRoutingTag(raw, tag, this.getGlobalFilter()));
  }

  /** 📅 만 뗀다(🆔 는 남긴다) — 📅 있는 task 의 일정을 GCal 에서 Inbox 로 옮겼을 때. */
  removeDue(task: VaultTask): Promise<string> {
    return this.apply(task, (raw) => TaskLine.removeDue(raw));
  }

  ensureId(task: VaultTask, id: string): Promise<string> {
    return this.apply(task, (raw) => TaskLine.setId(raw, id));
  }

  setDue(task: VaultTask, date: string): Promise<string> {
    return this.apply(task, (raw) => TaskLine.setDue(raw, date));
  }

  /**
   * 미일정화 — 📅 와 🆔 를 **함께** 뗀다(0.9.0~).
   *
   * GCal에서 이벤트가 지워졌으면 매핑(record)도 함께 폐기되므로, 줄에 남은 🆔 는 아무것도
   * 가리키지 않는 찌꺼기가 된다. 날짜를 다시 주면 그때 새로 발급된다 — 생성 루프의 첫
   * 관문이 `isValidDate(t.due)` 라 due 없는 줄에는 🆔 가 나가지 않는다.
   *
   * **한 번의 `apply` 로 처리한다** — 두 번 쓰면 드리프트 검사도 `modify` 이벤트도 두 번이다.
   */
  unschedule(task: VaultTask): Promise<string> {
    return this.apply(task, (raw) => TaskLine.removeId(TaskLine.removeDue(raw)));
  }

  /**
   * 🆔만 뗀다. 반복(🔁) 완료가 만든 중복 id 를 푸는 용도 — Tasks 가 새 회차 줄에 원본
   * id 를 복사하면 정본을 특정할 수 없어 그 id 가 영영 멈춘다 → SyncEngine 의 자동 정리
   */
  removeId(task: VaultTask): Promise<string> {
    return this.apply(task, (raw) => TaskLine.removeId(raw));
  }

  setStart(task: VaultTask, date: string): Promise<string> {
    return this.apply(task, (raw) => TaskLine.setStart(raw, date));
  }

  removeStart(task: VaultTask): Promise<string> {
    return this.apply(task, (raw) => TaskLine.removeStart(raw));
  }

  /** ⏰ 타임블록 지정(첫 필드 이모지 앞에 삽입 — Tasks 파싱을 깨지 않기 위해). */
  setTime(task: VaultTask, range: string): Promise<string> {
    return this.apply(task, (raw) => TaskLine.setTime(raw, range));
  }

  removeTime(task: VaultTask): Promise<string> {
    return this.apply(task, (raw) => TaskLine.removeTime(raw));
  }

  /** GCal 제목 → task 본문 제목 교체(정확히 1회 매칭될 때만, 아니면 throw로 skip). */
  replaceTitle(
    task: VaultTask,
    oldTitle: string,
    newTitle: string
  ): Promise<string> {
    return this.apply(task, (raw) => {
      const r = TaskLine.replaceTitle(raw, oldTitle, newTitle);
      if (r === null) throw new Error("title replace skipped (모호한 매칭)");
      return r;
    });
  }
}
