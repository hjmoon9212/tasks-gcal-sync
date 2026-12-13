/** 설정 탭 § 2. 캘린더 라우팅 — 캘린더 목록 · 기본 캘린더 · 보정 규칙. SettingsTab.display() 에서 그대로 옮겼다(0.12.9). */
import { Notice, Setting } from "obsidian";
import { SectionCtx } from "../controls";
import { inboxConflict } from "../../sync/inbox";

export function renderRoutingSection(ctx: SectionCtx): void {
  const { containerEl, plugin, rerender } = ctx;
  const s = plugin.settings;
  // ---- 2. 캘린더 라우팅 ----
  containerEl.createEl("h3", { text: "2. 캘린더 라우팅 (#gcal/캘린더명)" });
  containerEl.createEl("p", {
    text: "task에 #gcal/캘린더명 태그를 붙이면 그 이름의 캘린더로 보냅니다 (예: #gcal/Growth → Growth 캘린더, 자동 매칭). 태그가 없으면 기본 캘린더로. 먼저 캘린더 목록을 불러오세요.",
    cls: "setting-item-description",
  });

  new Setting(containerEl)
    .setName("캘린더 목록")
    .setDesc(
      s.calendars.length
        ? `${s.calendars.length}개 로드됨`
        : "아직 안 불러옴"
    )
    .addButton((b) =>
      b.setButtonText("목록 불러오기").onClick(async () => {
        try {
          const cals = await plugin.client.listCalendars();
          s.calendars = cals.map((c) => ({
            id: c.id,
            name: c.summary,
            color: c.backgroundColor,
            ...(c.accessRole === "reader" || c.accessRole === "freeBusyReader" ? { readOnly: true } : {}),
          }));
          await plugin.saveAll();
          new Notice(`${cals.length}개 캘린더 로드됨`);
          rerender();
        } catch (e: any) {
          new Notice("불러오기 실패: " + e.message);
          console.error(e);
        }
      })
    );

  const cals = s.calendars;

  // 기본 캘린더
  new Setting(containerEl)
    .setName("기본 캘린더")
    .setDesc("어느 규칙에도 매칭되지 않는 task가 갈 곳.")
    .addDropdown((d) => {
      d.addOption("", "— 선택 —");
      for (const c of cals) d.addOption(c.id, c.name);
      d.setValue(s.defaultCalendarId);
      d.onChange(async (v) => {
        s.defaultCalendarId = v;
        s.defaultCalendarName = cals.find((c) => c.id === v)?.name ?? "";
        await plugin.saveAll();
      });
    });

  // 📥 Inbox (0.14.0)
  new Setting(containerEl)
    .setName("📥 Inbox 캘린더")
    .setDesc(
      "📅 없는 미완료 task 를 이 캘린더의 오늘 날짜에 모아 둡니다. GCal 에서 날짜를 정하면 노트에 📅 가, " +
        "다른 캘린더로 옮기면 #gcal/ 태그가 써집니다. 비워 두면 꺼짐. 켜기 전에 명령 「Inbox 미리보기」로 올라갈 목록을 확인하세요."
    )
    .addDropdown((d) => {
      d.addOption("", "— 끔 —");
      for (const c of cals) d.addOption(c.id, c.name);
      d.setValue(s.inboxCalendarId);
      d.onChange(async (v) => {
        s.inboxCalendarId = v;
        s.inboxCalendarName = cals.find((c) => c.id === v)?.name ?? "";
        await plugin.saveAll();
        const why = inboxConflict(s);
        if (why) new Notice(`Inbox 캘린더가 ${why} → 꺼진 것으로 동작합니다. Inbox 전용 캘린더를 고르세요.`, 10000);
      });
    });
  new Setting(containerEl)
    .setName("Inbox 제외 폴더")
    .setDesc("쉼표로 구분. 이 폴더 아래 줄은 Inbox 에 올리지 않습니다(📅 있는 task 는 상관없음). 기본: Template/")
    .addText((t) =>
      t
        .setPlaceholder("Template/")
        .setValue((s.inboxExcludeFolders ?? []).join(", "))
        .onChange(async (v) => {
          s.inboxExcludeFolders = v
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean);
          await plugin.saveAll();
        })
    );

  // 보정 규칙 (선택)
  containerEl.createEl("h4", { text: "보정 규칙 (선택)" });
  containerEl.createEl("p", {
    text: "태그 이름과 실제 캘린더명이 다를 때만 사용 (예: #gcal/Personal → '개인 일정' 캘린더). 보통은 비워두면 됩니다.",
    cls: "setting-item-description",
  });
  s.rules.forEach((rule, idx) => {
    const setting = new Setting(containerEl)
      .addText((t) =>
        t
          .setPlaceholder("Personal (= #gcal/Personal)")
          .setValue(rule.tag)
          .onChange(async (v) => {
            rule.tag = v.trim();
            await plugin.saveAll();
          })
      )
      .addDropdown((d) => {
        d.addOption("", "— 캘린더 —");
        for (const c of cals) d.addOption(c.id, c.name);
        d.setValue(rule.calendarId);
        d.onChange(async (v) => {
          rule.calendarId = v;
          rule.calendarName = cals.find((c) => c.id === v)?.name ?? "";
          await plugin.saveAll();
        });
      })
      .addExtraButton((b) =>
        b
          .setIcon("trash")
          .setTooltip("규칙 삭제")
          .onClick(async () => {
            s.rules.splice(idx, 1);
            await plugin.saveAll();
            rerender();
          })
      );
    setting.controlEl.style.flexWrap = "wrap";
  });

  new Setting(containerEl).addButton((b) =>
    b.setButtonText("+ 규칙 추가").onClick(async () => {
      s.rules.push({ tag: "", calendarId: "", calendarName: "" });
      await plugin.saveAll();
      rerender();
    })
  );
}
