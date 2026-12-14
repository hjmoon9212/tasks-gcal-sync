/**
 * 노트 맥락(0.15.0) — 수집(taskContext) · 설명 블록 · 🆔 회수와의 공존 · "이벤트 설명 갱신" 명령.
 */
import { installFakeEnv } from "./helpers/fakeEnv";
installFakeEnv();

import { eq, ok, done } from "./helpers/assert";
import { DEFAULT_SETTINGS, PluginSettings } from "../src/settings/Settings";
import {
  cleanItemText,
  contextLines,
  looksSecret,
  noteName,
  taskContext,
  CTX_MAX_CHILDREN,
} from "../src/data/taskContext";
import { mergeDescription, noteBlock } from "../src/sync/codec/presentation";
import { blockTaskId } from "../src/sync/inbox";
import { backfillDescriptions } from "../src/sync/engine/maintenance";

const NOTE = [
  "# 프로젝트", // 0
  "## 이번 주", // 1
  "- [ ] 출시 준비 #task 📅 2026-12-20 🆔 par001", // 2
  "\t- [ ] #task 릴리스 노트 📅 2026-12-18 🆔 kid001", // 3
  "\t\t- 초안은 위키에", // 4
  "\t\t- [x] 목차 ✅ 2026-12-10", // 5
  "\t\t- api_key: sk-abcdefghijklmnopqrstuvwxyz0123456789", // 6 — 비밀 → 빠짐
  "\t- [ ] #task 배포 📅 2026-12-19", // 7
  "## 다음 주", // 8
  "- [ ] #task 회고 📅 2026-12-27", // 9
];
const CACHE = {
  headings: [
    { heading: "프로젝트", position: { start: { line: 0 } } },
    { heading: "이번 주", position: { start: { line: 1 } } },
    { heading: "다음 주", position: { start: { line: 8 } } },
  ],
  listItems: [
    { parent: -2, position: { start: { line: 2 } } },
    { parent: 2, position: { start: { line: 3 } } },
    { parent: 3, position: { start: { line: 4 } } },
    { parent: 3, position: { start: { line: 5 } } },
    { parent: 3, position: { start: { line: 6 } } },
    { parent: 2, position: { start: { line: 7 } } },
    { parent: -9, position: { start: { line: 9 } } },
  ],
};

const settings = (over: Partial<PluginSettings> = {}): PluginSettings => ({ ...DEFAULT_SETTINGS, ...over });
const codec = (over: Partial<PluginSettings> = {}) => ({ settings: settings(over), vaultName: () => "vault" });

(async () => {
  // ── 정리 함수
  eq(cleanItemText("\t- [ ] #task 릴리스 노트 📅 2026-12-18 🆔 kid001"), "릴리스 노트", "clean: 체크박스·태그·필드 제거");
  eq(cleanItemText("1. 번호 목록"), "번호 목록", "clean: 번호 목록");
  eq([...cleanItemText("- " + "가".repeat(200))].length, 80, "clean: 80자 상한");
  ok(looksSecret("api_key: x"), "secret: 키워드");
  ok(looksSecret("ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345"), "secret: 긴 토큰 모양");
  ok(!looksSecret("릴리스 노트 초안"), "secret: 평범한 줄 통과");
  eq(noteName("0. Note/a/출시.md"), "출시", "noteName");

  // ── 수집
  eq(
    taskContext("p/출시.md", NOTE, CACHE, 3),
    { note: "출시", heading: "이번 주", parent: "출시 준비", children: ["초안은 위키에", "목차"] },
    "ctx: 하위 task — 가장 가까운 제목 · 부모 · 하위(비밀 줄 제외)"
  );
  eq(
    taskContext("p/출시.md", NOTE, CACHE, 2),
    { note: "출시", heading: "이번 주", children: ["릴리스 노트", "배포"] },
    "ctx: 최상위 task — 부모 없음, 손자는 안 넣음"
  );
  eq(taskContext("p/출시.md", NOTE, CACHE, 9), { note: "출시", heading: "다음 주" }, "ctx: 다음 제목 아래");
  eq(taskContext("p/출시.md", NOTE, {}, 9), { note: "출시" }, "ctx: 캐시 비어도 노트 이름은 있음");
  {
    const lines = ["- [ ] #task 큰일"];
    const items: any[] = [{ parent: -1, position: { start: { line: 0 } } }];
    for (let i = 0; i < CTX_MAX_CHILDREN + 3; i++) {
      lines.push(`\t- 항목${i}`);
      items.push({ parent: 0, position: { start: { line: i + 1 } } });
    }
    const c = taskContext("x.md", lines, { listItems: items }, 0);
    eq(c.children!.length, CTX_MAX_CHILDREN + 1, "ctx: 하위 상한 + '외 N개' 한 줄");
    eq(c.children![CTX_MAX_CHILDREN], "… 외 3개", "ctx: 넘친 수");
  }

  // ── 설명 블록
  const t: any = {
    title: "릴리스 노트",
    path: "p/출시.md",
    line: 3,
    ctx: { note: "출시", heading: "이번 주", parent: "출시 준비", children: ["초안은 위키에"] },
  };
  const LINK = "obsidian://open?vault=vault&file=p%2F%EC%B6%9C%EC%8B%9C.md";
  eq(
    noteBlock(codec(), "kid001", t),
    `— tasks-gcal-sync —\n📁 vault\n🆔 kid001\n🔗 ${LINK}\n📄 출시 › 이번 주\n↑ 출시 준비\n↓ 초안은 위키에`,
    "block: 🆔 · 🔗 뒤에 맥락"
  );
  eq(
    noteBlock(codec({ descContext: false }), "kid001", t),
    `— tasks-gcal-sync —\n📁 vault\n🆔 kid001\n🔗 ${LINK}`,
    "block: 설정 끄면 예전 그대로"
  );
  eq(noteBlock(codec(), "kid001"), "— tasks-gcal-sync —\n📁 vault\n🆔 kid001", "block: task 없으면 예전 그대로");
  eq(contextLines({ note: "n" }), ["📄 n"], "lines: 노트만");
  ok(
    contextLines({ note: "🆔 x", heading: "📁 y", parent: "🆔 z", children: ["📁 w"] }).every(
      (l) => !/^(📁|🆔)/u.test(l)
    ),
    "lines: 어떤 줄도 📁/🆔 로 시작하지 않는다"
  );

  // ── HTML 태그 무력화(0.15.1) — GCal 은 설명을 HTML 로 그린다
  eq(
    contextLines({ note: "a<b>", heading: "<h>", parent: "x </div> y", children: ["짝 없는 `</div>` 를 못 잡음"] }),
    ["📄 a＜b＞ › ＜h＞", "↑ x ＜/div＞ y", "↓ 짝 없는 `＜/div＞` 를 못 잡음"],
    "lines: < > 는 전각으로"
  );
  ok(!/[<>]/.test(noteBlock(codec(), "kid001", { ...t, ctx: { note: "n", children: ["</div>"] } })), "block: 맥락에 < > 없음");

  // ── 🆔 회수(Claude 커넥터 이동)와 공존
  {
    const evil: any = { ...t, ctx: { note: "n", parent: "🆔 other1", children: ["🆔 other2"] } };
    const desc = mergeDescription(codec(), "메모", "kid001", evil);
    eq(blockTaskId(desc, "vault"), "kid001", "회수: 맥락 줄이 있어도 우리 🆔");
    eq(desc.split("\n")[0], "메모", "회수: 사용자 메모 보존");
  }

  // ── "이벤트 설명 갱신" 명령: task 를 찾아 넘기고, 같으면 PATCH 생략
  {
    const patches: any[] = [];
    const fresh = noteBlock(codec(), "kid001", t);
    const descs: Record<string, string> = {
      "ev-1": "메모\n\n— tasks-gcal-sync —\n📁 vault\n🆔 kid001", // 낡음 → 링크·맥락 붙여 PATCH
      "ev-2": "— tasks-gcal-sync —\n📁 vault\n🆔 none01", // 노트에 task 없음 → 지금과 같음 → 생략
    };
    const d: any = {
      settings: settings(),
      codec: codec(),
      state: { records: { kid001: { calendarId: "c", eventId: "ev-1" }, none01: { calendarId: "c", eventId: "ev-2" } } },
      client: {
        getEvent: async (_c: string, id: string) => ({ id, description: descs[id] }),
        patchEvent: async (...a: any[]) => {
          patches.push(a);
          return {};
        },
      },
      repo: { getTasks: async () => [{ ...t, id: "kid001" }] },
      saveState: async () => {},
    };
    const r = await backfillDescriptions(d);
    eq(r, { ok: 2, fail: 0 }, "갱신: 둘 다 확인");
    eq(patches, [["c", "ev-1", { description: "메모\n\n" + fresh }]], "갱신: 바뀐 것만 PATCH(링크·맥락 포함)");

    const failing: any = { ...d, repo: { getTasks: async () => { throw new Error("x"); } } };
    const warn = console.warn;
    console.warn = () => {};
    patches.length = 0;
    eq(await backfillDescriptions(failing), { ok: 2, fail: 0 }, "갱신: task 수집 실패해도 🆔 만으로 진행");
    console.warn = warn;
    eq(patches.length, 0, "갱신: task 없이는 둘 다 지금과 같음");
  }

  done();
})();
