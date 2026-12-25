import type { RoomView, StateView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DICTIONARIES, LANGUAGE_KEY } from "../i18n.ts";
import type { Result } from "../api.ts";
import { fail, houseHoldView, ok, roomView, stateView } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import type { PanelOptions } from "../../test/panel.ts";
import { mountTestPanel, unmountPanels } from "../../test/panel.ts";

const en = DICTIONARIES.en;
const HOUR = 3_600_000;

afterEach(() => {
  vi.useRealTimers();
  unmountPanels();
});

/** 17 December 2026 at `hour`:`minute` in Amsterdam (UTC+1 in winter). */
function local(hour: number, minute = 0): number {
  return Date.UTC(2026, 11, 17, hour - 1, minute);
}

/** The panel's clock: 13:00 in the house. */
const NOW = local(13);

function living(over: Partial<RoomView> = {}): RoomView {
  return roomView({
    roomId: "living",
    name: "Living room",
    currentTemperature: 19.8,
    target: 21,
    minTemp: 16,
    maxTemp: 24,
    overrideEnd: "next_change",
    overrideDurationMs: 2 * HOUR,
    nextChangeAt: local(17),
    nextTarget: 17,
    nextChangeEndAt: local(17),
    thermostat: { kind: "schedule" },
    ...over,
  });
}

function house(room: RoomView = living(), over: Partial<StateView> = {}): StateView {
  return stateView({ timeZone: "Europe/Amsterdam", rooms: [room], ...over });
}

/** The whole panel with the living room's quick change open. */
async function openSheet(options: PanelOptions = {}) {
  const panel = await mountTestPanel({ state: house(), nowMs: NOW, ...options });
  const { app } = panel;
  find(app, "hm-rooms", "hm-room-card", "button.temperature").click();
  await settled(app);
  const sheet = (...path: string[]): HTMLElement => find(app, "hm-quick-change", ...path);
  const press = async (...path: string[]): Promise<void> => {
    sheet(...path).click();
    await settled(app);
  };
  const choose = async (selector: string, value: string, event = "change"): Promise<void> => {
    const field = sheet(selector) as HTMLInputElement | HTMLSelectElement;
    field.value = value;
    field.dispatchEvent(new Event(event, { bubbles: true, composed: true }));
    await settled(app);
  };
  const isOpen = (): boolean => maybe(app, "hm-quick-change", ".sheet") !== undefined;
  return { ...panel, sheet, press, choose, isOpen };
}

function summary(what: string, end: string): string {
  return en["panel.quick.summary"].replace("{what}", what).replace("{end}", end);
}

function disabled(element: HTMLElement): boolean {
  return (element as HTMLButtonElement).disabled;
}

describe("hm-quick-change", () => {
  describe("open", () => {
    it("starts from the room's target and its default end rule", async () => {
      const { sheet } = await openSheet();
      expect(deepText(sheet(".target"))).toBe("21.0 °C");
      expect(sheet('button[data-end="next_change"]').getAttribute("aria-pressed")).toBe("true");
      expect(sheet('button[data-end="hours"]').getAttribute("aria-pressed")).toBe("false");
    });

    it("shows the resolved end before Save", async () => {
      const { sheet } = await openSheet();
      expect(deepText(sheet(".summary"))).toBe(summary("21.0 °C", "17:00"));
    });

    describe("With a refusal from an earlier opening", () => {
      it("shows no error", async () => {
        const { app, press, isOpen } = await openSheet({
          client: { override: vi.fn(() => Promise.resolve(fail("room_unknown"))) },
        });
        await press("button.save");
        expect(maybe(app, "hm-quick-change", ".error")).toBeDefined();
        await press("button.close");
        find(app, "hm-rooms", "hm-room-card", "button.temperature").click();
        await settled(app);
        expect(isOpen()).toBe(true);
        expect(maybe(app, "hm-quick-change", ".error")).toBeUndefined();
      });
    });
  });

  describe("render", () => {
    const presetTexts = (app: HTMLElement): readonly string[] =>
      findAll(app, "hm-quick-change", "[data-preset]").map(deepText);

    describe("With the room's Comfort at 21", () => {
      const own = { comfort: 21, eco: 17.5, frost: 7, boost: 24 };
      const room = living({ presets: own, presetTargets: own });
      const state = house(room, { presets: { comfort: 20, eco: 17, frost: 7, boost: 24 } });

      it("shows Comfort 21°", async () => {
        const { app } = await openSheet({ state });
        expect(presetTexts(app)).toEqual(["Comfort 21°", "Eco 17.5°", "Frost 7°", "Boost 24°"]);
      });

      it("writes them the Russian way in Russian", async () => {
        const { app } = await openSheet({ state, stored: { [LANGUAGE_KEY]: "ru" } });
        expect(presetTexts(app).slice(0, 2)).toEqual(["Комфорт 21°", "Эко 17,5°"]);
      });
    });

    describe("With Boost 35 and a valve that goes up to 30", () => {
      it("shows the 30° that the change saves", async () => {
        const presets = { comfort: 21, eco: 17.5, frost: 7, boost: 35 };
        const room = living({ presets, presetTargets: { ...presets, boost: 30 } });
        const { app } = await openSheet({ state: house(room) });
        expect(presetTexts(app).at(-1)).toBe("Boost 30°");
      });
    });

    describe("With no presets in the state", () => {
      it("shows the names only", async () => {
        const { app } = await openSheet();
        expect(presetTexts(app)).toEqual(
          (["comfort", "eco", "frost", "boost"] as const).map((name) => en[`panel.preset.${name}`]),
        );
      });
    });

    describe('The change would wait under the hold in force (manual change is "ignore")', () => {
      it("says so before Save, naming the hold", async () => {
        const room = living({ house: houseHoldView({ celsius: 16 }), houseModeChange: "ignore" });
        const { sheet } = await openSheet({ state: house(room) });
        const note = deepText(sheet(".waits"));
        expect(note).toContain(en["house.mode.away"]);
        expect(note).toContain(en["panel.quick.waits.end"]);
      });
    });

    describe("The hold in force lets a new change through", () => {
      it("says nothing of waiting", async () => {
        const room = living({ house: houseHoldView(), houseModeChange: "resume_heating" });
        const { app } = await openSheet({ state: house(room) });
        expect(maybe(app, "hm-quick-change", ".waits")).toBeUndefined();
      });
    });

    describe("With the same temperature and end as the override in force", () => {
      it("does not say that Save replaces it, until one of them is changed", async () => {
        const room = living({
          thermostat: {
            kind: "override",
            target: 21,
            rule: "next_change",
            endsAt: local(17),
            since: local(11),
          },
          house: houseHoldView({ state: "resumed", holdsValves: false, since: local(12) }),
          houseModeChange: "ignore",
        });
        const { app, sheet, press } = await openSheet({ state: house(room) });
        const replaces = "replaces the earlier change";
        expect(maybe(app, "hm-quick-change", ".waits")).toBeUndefined();
        await press("button.raise");
        expect(deepText(sheet(".waits"))).toContain(replaces);
        await press("button.lower");
        expect(maybe(app, "hm-quick-change", ".waits")).toBeUndefined();
        await press('button[data-end="cancel"]');
        expect(deepText(sheet(".waits"))).toContain(replaces);
      });
    });

    describe("Writes held or broker down", () => {
      it("says the change is saved but not sent yet", async () => {
        const held = await openSheet({ state: house(living(), { held: true }) });
        expect(deepText(held.sheet(".unsent"))).toBe(en["panel.unsent.held"]);
        unmountPanels();
        const down = await openSheet({ state: house(living(), { links: { z2m: false } }) });
        expect(deepText(down.sheet(".unsent"))).toBe(en["panel.unsent.link_down"]);
      });
      it("states only the fault when the saved valve records cannot be read", async () => {
        const records = { ledgerReadable: false } as const;
        const held = await openSheet({ state: house(living(), { ...records, held: true }) });
        expect(deepText(held.sheet(".unsent"))).toBe(en["panel.unsent.held.fault"]);
        unmountPanels();
        const links = { z2m: false };
        const down = await openSheet({ state: house(living(), { ...records, links }) });
        expect(deepText(down.sheet(".unsent"))).toBe(en["panel.unsent.link_down.fault"]);
      });
    });

    describe("With the preset in force chosen again", () => {
      const presetTargets = { comfort: 21, eco: 17, frost: 7, boost: 24 };
      const running = { kind: "override", since: local(12, 50) } as const;
      const boost = living({
        presetTargets,
        thermostat: {
          ...running,
          preset: "boost",
          target: 24,
          rule: "timer",
          endsAt: local(13, 20),
        },
      });
      const already = (what: string, end: string): string =>
        en["panel.quick.summary_runs"].replace("{what}", what).replace("{end}", end);
      it("says that it runs already and that Save leaves its end", async () => {
        const { press, sheet } = await openSheet({ state: house(boost) });
        await press('button[data-preset="boost"]');
        expect(deepText(sheet(".summary"))).toBe(already("Boost", "13:20"));
        const thermostat = {
          ...running,
          preset: "comfort",
          target: 21,
          rule: "timer",
          endsAt: local(14, 50),
        } as const;
        const comfort = living({ presetTargets, thermostat, overrideEnd: "timer" });
        unmountPanels();
        const other = await openSheet({ state: house(comfort) });
        await other.press('button[data-preset="comfort"]');
        expect(deepText(other.sheet(".summary"))).toBe(already("Comfort", "14:50"));
      });
      it("says the new end once one is picked", async () => {
        const { press, sheet } = await openSheet({ state: house(boost) });
        await press('button[data-preset="boost"]');
        await press('button[data-end="hours"]');
        expect(deepText(sheet(".summary"))).toBe(summary("Boost", "13:30"));
      });
      it("says the new end for a preset whose temperature has changed since", async () => {
        const changed = { ...boost, presetTargets: { ...presetTargets, boost: 25 } };
        const { press, sheet } = await openSheet({ state: house(changed) });
        await press('button[data-preset="boost"]');
        expect(deepText(sheet(".summary"))).toBe(summary("Boost", "13:30"));
      });
    });
  });

  describe("+ or − at the limit", () => {
    it("the button is disabled", async () => {
      const { sheet, press } = await openSheet({ state: house(living({ target: 23.5 })) });
      expect(disabled(sheet(".raise"))).toBe(false);
      await press(".raise");
      expect(disabled(sheet(".raise"))).toBe(true);
      expect(disabled(sheet(".lower"))).toBe(false);
      unmountPanels();
      const lowest = await openSheet({ state: house(living({ target: 16 })) });
      expect(disabled(lowest.sheet(".lower"))).toBe(true);
    });
  });

  describe("a length under an hour", () => {
    it('reads in minutes ("For 30 min")', async () => {
      const { sheet, press } = await openSheet();
      await press('[data-preset="boost"]');
      expect(deepText(sheet('[data-end="hours"]'))).toBe("For 30 min");
      expect(deepText(sheet(".hours option"))).toBe("30 min");
    });
  });

  describe("Until a time", () => {
    describe("With 18:00 at 13:00", () => {
      it("says today", async () => {
        const { sheet, press, choose } = await openSheet();
        await press('button[data-end="until"]');
        await choose("input.until", "18:00", "input");
        expect(deepText(sheet(".until-hint"))).toBe(en["panel.quick.today"]);
      });
    });

    describe("With 08:00 at 13:00 and a 24 h cap", () => {
      it("says tomorrow and at most 24 h", async () => {
        const { sheet, press, choose } = await openSheet({
          state: house(living({ overrideMaxMs: 24 * HOUR })),
        });
        await press('button[data-end="until"]');
        await choose("input.until", "08:00", "input");
        expect(deepText(sheet(".until-hint"))).toBe(
          `${en["panel.quick.tomorrow"]} · ${en["panel.quick.at_most"].replace("{hours}", "24")}`,
        );
      });
    });

    describe("With 18:00 and a 2 h cap at 13:00", () => {
      const capped = { state: house(living({ overrideMaxMs: 2 * HOUR })) };

      it("shows the at-most message", async () => {
        const { sheet, press, choose } = await openSheet(capped);
        await press('button[data-end="until"]');
        await choose("input.until", "18:00", "input");
        expect(deepText(sheet(".too-late"))).toBe(
          en["panel.quick.too_late"].replace("{hours}", "2"),
        );
      });

      it("disables Save and shows no end", async () => {
        const { app, sheet, press, choose } = await openSheet(capped);
        await press('button[data-end="until"]');
        await choose("input.until", "18:00", "input");
        expect(disabled(sheet("button.save"))).toBe(true);
        expect(maybe(app, "hm-quick-change", ".summary")).toBeUndefined();
      });

      it("leaves Turn off enabled (an off is not capped)", async () => {
        const { sheet, press, choose } = await openSheet(capped);
        await press('button[data-end="until"]');
        await choose("input.until", "18:00", "input");
        expect(disabled(sheet("button.off"))).toBe(false);
      });
    });

    describe("With the field emptied", () => {
      it("disables Save and Turn off", async () => {
        const { sheet, press, choose } = await openSheet();
        await press('button[data-end="until"]');
        await choose("input.until", "", "input");
        expect(disabled(sheet("button.save"))).toBe(true);
        expect(disabled(sheet("button.off"))).toBe(true);
      });
    });
  });

  describe("a call in flight", () => {
    function held() {
      let answer: (result: Result<void>) => void = () => undefined;
      const override = vi.fn(
        () =>
          new Promise<Result<void>>((resolve) => {
            answer = resolve;
          }),
      );
      return {
        override,
        answer: (result: Result<void>) => {
          answer(result);
        },
      };
    }

    it("disables Save, Turn off and Close", async () => {
      const call = held();
      const { sheet, press } = await openSheet({ client: { override: call.override } });
      await press("button.save");
      expect(disabled(sheet("button.save"))).toBe(true);
      expect(disabled(sheet("button.off"))).toBe(true);
      expect(disabled(sheet("button.close"))).toBe(true);
    });

    it("sends one request for a double tap", async () => {
      const call = held();
      const { app, client, sheet, isOpen } = await openSheet({
        client: { override: call.override },
      });
      sheet("button.save").click();
      sheet("button.save").click();
      await settled(app);
      expect(client.override).toHaveBeenCalledTimes(1);
      call.answer(ok(undefined));
      await settled(app);
      expect(isOpen()).toBe(false);
    });
  });

  describe("live update (Review Focus 2)", () => {
    describe("With the target stepped to 23.5 and a state message saying target 21", () => {
      it("still shows 23.5", async () => {
        const { sheet, press, push } = await openSheet();
        for (let i = 0; i < 5; i += 1) await press("button.raise");
        expect(deepText(sheet(".target"))).toBe("23.5 °C");
        await push(house(living({ target: 21 }), { revision: 4 }));
        expect(deepText(sheet(".target"))).toBe("23.5 °C");
      });

      it("keeps the end pick", async () => {
        const { sheet, press, choose, push } = await openSheet();
        await press("button.raise");
        await press('button[data-end="hours"]');
        await choose("select.hours", "3");
        await push(house(living({ target: 21 }), { revision: 4 }));
        expect(sheet('button[data-end="hours"]').getAttribute("aria-pressed")).toBe("true");
        expect((sheet("select.hours") as HTMLSelectElement).value).toBe("3");
      });
    });
  });

  describe("clock", () => {
    describe('With "For 3 hours" and a minute passing', () => {
      it("moves the shown end a minute", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        let now = NOW;
        const { app, sheet, press, choose } = await openSheet({ clock: () => now });
        await press('button[data-end="hours"]');
        await choose("select.hours", "3");
        expect(deepText(sheet(".summary"))).toBe(summary("21.0 °C", "16:00"));
        now += 60_000;
        vi.advanceTimersByTime(60_000);
        await settled(app);
        expect(deepText(sheet(".summary"))).toBe(summary("21.0 °C", "16:01"));
      });
    });
  });

  describe("save", () => {
    describe('With a target and "For 3 hours"', () => {
      it("calls override with target and { rule: timer, durationMs: 3 h }, then closes", async () => {
        const { client, press, choose, isOpen } = await openSheet();
        await press("button.raise");
        await press('button[data-end="hours"]');
        await choose("select.hours", "3");
        await press("button.save");
        expect(client.override).toHaveBeenCalledWith("living", {
          target: 21.5,
          end: { rule: "timer", durationMs: 3 * HOUR },
        });
        expect(isOpen()).toBe(false);
      });
    });

    describe("With a preset Boost", () => {
      it("calls override with preset boost", async () => {
        const { client, press } = await openSheet();
        await press('button[data-preset="boost"]');
        await press("button.save");
        expect(client.override).toHaveBeenCalledWith("living", { preset: "boost" });
      });
    });

    describe('With "Until a time" 18:00 refused override_until_invalid', () => {
      const refused = {
        client: {
          override: vi.fn(() =>
            Promise.resolve(fail("override_until_invalid", { until: "2026-12-17T17:00:00.000Z" })),
          ),
        },
      };

      it("stays open and shows the error text", async () => {
        const { client, sheet, press, choose, isOpen } = await openSheet(refused);
        await press('button[data-end="until"]');
        await choose("input.until", "18:00", "input");
        await press("button.save");
        expect(client.override).toHaveBeenCalledWith("living", {
          target: 21,
          end: { rule: "timer", until: "2026-12-17T17:00:00.000Z" },
        });
        expect(isOpen()).toBe(true);
        expect(deepText(sheet(".error"))).toBe(
          en["error.override_until_invalid"].replace("{until}", "18:00"),
        );
      });

      it("leaves the toast empty", async () => {
        const { app, press, choose } = await openSheet(refused);
        await press('button[data-end="until"]');
        await choose("input.until", "18:00", "input");
        await press("button.save");
        expect(maybe(app, ".toast")).toBeUndefined();
      });
    });
  });

  describe("Turn off and Resume schedule", () => {
    it("call off and resume", async () => {
      const { app, client, press, isOpen } = await openSheet();
      await press("button.off");
      expect(client.off).toHaveBeenCalledWith("living", {});
      expect(isOpen()).toBe(false);
      find(app, "hm-rooms", "hm-room-card", "button.temperature").click();
      await settled(app);
      await press("button.resume");
      expect(client.resume).toHaveBeenCalledWith("living");
    });
  });

  describe("Close", () => {
    it("closes without a call", async () => {
      const { client, press, isOpen } = await openSheet();
      await press("button.close");
      expect(isOpen()).toBe(false);
      expect(client.override).not.toHaveBeenCalled();
    });
  });

  describe("family viewer", () => {
    it("can use every control (all are family routes)", async () => {
      const { app, client, press } = await openSheet({ me: { role: "family" } });
      const controls = findAll(app, "hm-quick-change", "button, select, input");
      expect(controls.length).toBeGreaterThan(0);
      expect(controls.filter((control) => (control as HTMLButtonElement).disabled)).toEqual([]);
      await press("button.save");
      expect(client.override).toHaveBeenCalledWith("living", {
        target: 21,
        end: { rule: "next_change" },
      });
    });
  });
});
