/**
 * task 의 **노트 맥락** — 이벤트 설명에 싣는 노트 이름 · 바로 위 제목 · 부모 · 하위 항목 (0.15.0).
 *
 * ⛔ **맥락이 바뀌었다고 push 하지 않는다(얹히기).** 스냅샷(privateProps)에 넣지 않으므로
 * 맥락만 바뀐 task 는 이벤트를 건드리지 않는다. 날짜·체크·제목 같은 다른 이유로 설명을
 * 다시 쓸 때 함께 실릴 뿐이다. 설명을 PATCH 하려면 사용자 메모를 지키려고 현재 설명이
 * 필요하고(GET), 맥락 변화마다 GET+PATCH 2회를 쓰는 건 과하다고 판단했다(2026-12-14).
 * 낡은 맥락을 당장 고치고 싶으면 명령 "이벤트 설명 갱신" 을 쓴다.
 *
 * 앞뒤 줄 · 들여쓴 메모는 **넣지 않는다** — 자주 바뀌고, 계정 정보 같은 게 섞이기 쉽다.
 */

/** metadataCache 의 필요한 부분만(테스트가 가볍게 흉내 낼 수 있게). */
export interface ContextCache {
  headings?: { heading: string; position: { start: { line: number } } }[];
  listItems?: { parent?: number; position: { start: { line: number } } }[];
}

export interface TaskContext {
  /** 노트 이름(확장자 없음). */
  note: string;
  /** task 위에서 가장 가까운 제목(레벨 무관). */
  heading?: string;
  /** 부모 목록 항목의 본문(체크박스·Tasks 필드·태그 뗀 것). */
  parent?: string;
  /** 바로 아래 하위 항목들의 본문. */
  children?: string[];
}

export const CTX_MAX_CHILDREN = 8;
export const CTX_MAX_ITEM = 80;

/** 체크박스 · Tasks 이모지 필드 · 태그를 떼고 사람이 읽을 본문만 남긴다. */
export function cleanItemText(line: string): string {
  let s = line.replace(/\r$/, "").replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?/, "");
  // Tasks 필드는 줄 끝에 모인다 — 첫 필드 이모지부터 끝까지 버린다.
  const cut = s.search(/[📅🛫⏳✅➕❌🔁🆔⛔🔺⏫🔼🔽⏬⏰]/u);
  if (cut >= 0) s = s.slice(0, cut);
  s = s
    .split(/\s+/)
    .filter((w) => !w.startsWith("#"))
    .join(" ")
    .trim();
  if ([...s].length > CTX_MAX_ITEM) s = [...s].slice(0, CTX_MAX_ITEM - 1).join("") + "…";
  return s;
}

/**
 * 비밀처럼 보이는 줄 — 설명은 캘린더를 공유한 사람에게도 보인다. 패턴 검사라 완벽하지 않다.
 * 걸리면 그 항목만 뺀다(맥락이 조금 덜 보이는 쪽이 낫다).
 */
export function looksSecret(s: string): boolean {
  if (/(password|passwd|비밀번호|비번|token|api[_ -]?key|secret|\bpw\s*[:=]|credential)/i.test(s)) return true;
  // 공백 없는 긴 영숫자 덩어리(키·토큰 모양)
  return /[A-Za-z0-9_\-+/=]{32,}/.test(s);
}

function keep(s: string): string | undefined {
  return s && !looksSecret(s) ? s : undefined;
}

export function noteName(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.md$/i, "");
}

/** lines·cache 는 그 노트 전체. lineNo 는 task 줄(0-based). */
export function taskContext(
  path: string,
  lines: string[],
  cache: ContextCache,
  lineNo: number
): TaskContext {
  const ctx: TaskContext = { note: noteName(path) };

  let best = -1;
  for (const h of cache.headings ?? []) {
    const l = h.position.start.line;
    if (l < lineNo && l > best) {
      best = l;
      const v = keep(h.heading.trim());
      if (v) ctx.heading = v;
      else delete ctx.heading;
    }
  }

  const items = cache.listItems ?? [];
  const me = items.find((li) => li.position.start.line === lineNo);
  // Obsidian: parent 가 음수면 최상위 항목이다.
  if (me && typeof me.parent === "number" && me.parent >= 0 && lines[me.parent] !== undefined) {
    const v = keep(cleanItemText(lines[me.parent]));
    if (v) ctx.parent = v;
  }

  const kids: string[] = [];
  let more = 0;
  for (const li of items) {
    if (li.parent !== lineNo) continue;
    const raw = lines[li.position.start.line];
    if (raw === undefined) continue;
    const v = keep(cleanItemText(raw));
    if (!v) continue;
    if (kids.length < CTX_MAX_CHILDREN) kids.push(v);
    else more++;
  }
  if (more) kids.push(`… 외 ${more}개`);
  if (kids.length) ctx.children = kids;
  return ctx;
}

/**
 * 설명 블록에 붙일 줄들. **어떤 줄도 📁·🆔 로 시작하지 않는다** — `blockTaskId` 가 마커 아래
 * 첫 `📁`/`🆔` 줄로 볼트·id 를 읽으므로(Claude 커넥터 이동 회수의 유일한 끈) 노트 본문이 그
 * 자리를 차지하면 안 된다. 그래서 줄마다 고정 접두사를 붙이고, 블록에서도 🆔 뒤에 둔다.
 */
export function contextLines(c: TaskContext): string[] {
  const h = noHtml;
  const out = [c.heading ? `📄 ${h(c.note)} › ${h(c.heading)}` : `📄 ${h(c.note)}`];
  if (c.parent) out.push(`↑ ${h(c.parent)}`);
  for (const k of c.children ?? []) out.push(`↓ ${h(k)}`);
  return out;
}

/**
 * `<` `>` 를 전각 `＜` `＞` 로 (0.15.1).
 *
 * ⛔ **GCal 은 설명을 HTML 로 그린다.** 노트 본문에 적힌 `</div>` 가 하위 항목으로 실리자 GCal 웹에서
 * 그 일정의 상세 창이 열리지 않았다(2026-12-14 ob_Moon `MLyBww`). `&lt;` 로 이스케이프하지 않은 이유:
 * 설명을 HTML 로 그리는지는 클라이언트(웹 · Android · iOS)마다 달라 어떤 곳에선 `&lt;` 가 글자 그대로
 * 보인다. 비슷하게 생긴 글자로 바꾸면 어디서든 같게 보인다. 사용자 메모(마커 위)는 건드리지 않는다.
 */
export function noHtml(s: string): string {
  return s.replace(/</g, "＜").replace(/>/g, "＞");
}
