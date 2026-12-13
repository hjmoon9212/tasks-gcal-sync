/**
 * `#gcal/<이름>` 라우팅 태그를 줄에서 바꾸거나 떼는 순수 함수(0.14.0~).
 *
 * GCal 에서 일정을 다른 캘린더로 옮긴 것을 노트에 돌려줄 때 쓴다. **sync 전용**이라 공유 파일
 * (src/shared/tasks/TaskLine.ts)에 넣지 않았다 — 뷰는 라우팅 태그를 쓰지 않는다.
 *
 * 규칙:
 *  - 기존 `#gcal/…` 이 있으면 **첫 번째 자리에서** 교체하고 나머지는 지운다(태그가 둘이면
 *    `resolveCalendar` 는 첫 번째만 본다 — 남겨 두면 다음 사람이 헷갈린다).
 *  - 없으면 globalFilter 태그(`#task`, `#task/sheet` …) **바로 뒤**에 넣는다. 줄 끝에 붙이지
 *    않는다 — 이모지 필드 뒤에 태그를 두면 Tasks 의 끝에서부터 벗기는 파싱이 앞 필드를 놓친다.
 *  - globalFilter 도 없으면 첫 이모지 필드 앞, 그것도 없으면 줄 끝.
 *  - `tag === null` 이면 떼기만 한다.
 */
const ROUTE_RE = /(^|\s)#gcal\/[A-Za-z0-9_/\-가-힣]+/gu;
const FIELD_RE = /\s(?:📅|⏳|🛫|✅|➕|🆔|⛔|❌|🔁|🏁|⏰|🔺|⏫|🔼|🔽|⏬)/u;

/** 첫 태그 자리 표시. 사용 영역(PUA) 문자 — 소스에 직접 적지 않는다(편집기가 실제 문자로 바꾼다). */
const MARK = String.fromCharCode(0xe000);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function setRoutingTag(raw: string, tag: string | null, globalFilter: string): string {
  // 1) 첫 기존 태그 자리에 표시를 남기고 나머지는 지운다
  let first = -1;
  let out = raw.replace(ROUTE_RE, (_m, lead: string, offset: number) => {
    if (first < 0) {
      first = offset + lead.length;
      return lead + MARK;
    }
    return "";
  });
  if (first >= 0) {
    out = tag === null ? out.replace(" " + MARK, "").replace(MARK, "") : out.replace(MARK, tag);
    return out.replace(/ {2,}/g, " ").replace(/\s+$/, "");
  }
  if (tag === null) return raw;

  // 2) 없으면 globalFilter 태그 바로 뒤
  if (globalFilter) {
    const re = new RegExp(
      "(^|\\s)(" + escapeRegExp(globalFilter) + "[\\w/\\-\\uAC00-\\uD7A3]*)",
      "u"
    );
    const m = raw.match(re);
    if (m && m.index !== undefined) {
      const at = m.index + m[1].length + m[2].length;
      return raw.slice(0, at) + " " + tag + raw.slice(at);
    }
  }
  // 3) 첫 이모지 필드 앞, 없으면 줄 끝
  const f = raw.match(FIELD_RE);
  if (f && f.index !== undefined) {
    return raw.slice(0, f.index) + " " + tag + raw.slice(f.index);
  }
  return raw.replace(/\s+$/, "") + " " + tag;
}
