import type { RoomView, StateView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient, Result } from "../api.ts";
import { DICTIONARIES, translator } from "../i18n.ts";
import { errorText, formatTemperature, problemText } from "../render.ts";
import {
  apiError,
  contactView,
  fail,
  houseHoldView,
  houseView,
  problemView,
  roomView,
  scheduleView,
  sensorView,
  stateView,
  valveView,
} from "../../test/builders.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import { mountTestPanel, unmountPanels } from "../../test/panel.ts";

const en = DICTIONARIES.en;
const NOW = Date.UTC(2026, 11, 17, 12);
const MINUTE = 60_000;

afterEach(unmountPanels);

function living(over: Partial<RoomView> = {}): RoomView {
  return roomView({
    roomId: "living",
    name: "Living room",
    currentTemperature: 19.6,
    target: 20,
    scheduleId: "home",
    scheduleName: "Home",
    valveIds: ["z2m:0x01", "z2m:0x02"],
    sensors: [
      sensorView({ ref: "ha:sensor.sofa", name: "Sofa corner", celsius: 19.4, seenAt: NOW }),
      sensorView({
        ref: "ha:sensor.shelf",
        name: "Shelf sensor",
        celsius: 18.1,
        seenAt: NOW - 180 * MINUTE,
        leftOut: true,
      }),
    ],
    contacts: [
      contactView({
        ref: "ha:binary_sensor.hall_door",
        name: "Hallway door",
        role: "inner_door",
        open: true,
      }),
    ],
    overrideEnd: "next_change",
    houseModeChange: "resume_heating",
    childLock: "always",
    childLockSource: "room",
    childLockSetting: "always",
    ...over,
  });
}

function house(room: RoomView = living()): StateView {
  return stateView({
    rooms: [room],
    schedules: [scheduleView(), scheduleView({ id: "work", name: "Work" })],
    childLock: "off",
    valves: [
      valveView({
        valveId: "z2m:0x01",
        name: "By the window",
        roomId: "living",
        modelId: "TRV-ZBT",
        firmware: "1.1.0",
        battery: 78,
        mode: "auto",
        reads: "external",
        heardAt: NOW - 4 * MINUTE,
        sync: "in_sync",
      }),
      valveView({
        valveId: "z2m:0x02",
        name: "Vertical radiator",
        roomId: "living",
        modelId: "TRVZB",
        firmware: "1.4.4",
        battery: 41,
        mode: "auto",
        reads: "own",
        heardAt: NOW - MINUTE,
        sync: "pending",
        syncReason: "waiting_for_budget",
      }),
    ],
  });
}

async function openPage(roomChoice?: ApiClient["roomChoice"], state = house()) {
  return mountTestPanel({
    state,
    hash: "#/rooms/living",
    nowMs: NOW,
    client: roomChoice === undefined ? {} : { roomChoice: vi.fn(roomChoice) },
  });
}

function choice(app: HTMLElement, key: string): HTMLSelectElement {
  return find(
    app,
    "hm-room-page",
    "hm-room-choices",
    `.choice[data-key="${key}"] select`,
  ) as HTMLSelectElement;
}

function pick(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

/** The link beside the schedule choice; undefined while there is none. */
const scheduleLink = (app: HTMLElement): HTMLElement | undefined =>
  maybe(app, "hm-room-page", "hm-room-choices", '.choice[data-key="schedule"] a');

describe("hm-room-page", () => {
  describe("render", () => {
    describe("With a room of two valves, one sensor left out and an inner door open", () => {
      it("lists both valves with firmware, reads, last heard and sync reason", async () => {
        const { app } = await openPage();
        const rows = findAll(app, "hm-room-page", "hm-room-valves", ".valve");
        expect(rows).toHaveLength(2);
        const [first, second] = rows.map((row) => deepText(row));
        expect(first).toContain("By the window");
        expect(first).toContain(en["panel.valves.firmware"].replace("{version}", "1.1.0"));
        expect(first).toContain(en["panel.valves.reads.external"]);
        expect(first).toContain(en["panel.age.minutes"].replace("{n}", "4"));
        expect(second).toContain(en["panel.valves.firmware"].replace("{version}", "1.4.4"));
        expect(second).toContain(en["panel.valves.reads.own"]);
        expect(second).toContain(en["panel.age.minutes"].replace("{n}", "1"));
        expect(second).toContain(en["sync_reason.waiting_for_budget"]);
      });

      it("marks the sensor left out", async () => {
        const { app } = await openPage();
        const rows = findAll(app, "hm-room-page", "hm-room-setup", "hm-room-sensors", ".sensor");
        const marks = rows.map((row) => {
          const mark = maybe(row, ".left-out");
          return mark === undefined ? undefined : deepText(mark);
        });
        expect(marks).toEqual([undefined, en["panel.sensors.left_out"]]);
      });

      it("shows the inner door open without a window badge", async () => {
        const { app } = await openPage();
        const row = find(app, "hm-room-page", "hm-room-setup", "hm-room-contacts", ".contact");
        expect(deepText(find(row, ".state"))).toBe(en["panel.contacts.open"]);
        expect(maybe(row, ".badge")).toBeUndefined();
      });
    });

    describe("With a room on Bedrooms", () => {
      const bedroom = () =>
        openPage(undefined, {
          ...house(living({ scheduleId: "bedrooms", scheduleName: "Bedrooms" })),
          schedules: [scheduleView(), scheduleView({ id: "bedrooms", name: "Bedrooms" })],
        });
      it("links to the Bedrooms schedule beside the choice", async () => {
        const { app } = await bedroom();
        expect(scheduleLink(app)?.getAttribute("href")).toBe("#/schedules/bedrooms");
      });
      it("names the schedule in the link", async () => {
        const { app } = await bedroom();
        const link = scheduleLink(app);
        expect(link === undefined ? undefined : deepText(link)).toBe("Open “Bedrooms”");
      });
      it("needs nothing a family member may not read", async () => {
        const { client } = await bedroom();
        expect(client.config).not.toHaveBeenCalled();
      });
    });

    describe("With a room on a schedule the state does not have", () => {
      it("shows no link", async () => {
        const { app } = await openPage(undefined, { ...house(), schedules: [] });
        expect(scheduleLink(app)).toBeUndefined();
      });
    });

    describe("With a room on no schedule", () => {
      it("shows no link", async () => {
        const { app } = await openPage(undefined, house(roomView({ roomId: "living" })));
        expect(scheduleLink(app)).toBeUndefined();
      });
    });
  });

  describe("render, any room", () => {
    const page = async (over: Partial<RoomView>) => {
      const { app } = await mountTestPanel({ state: house(living(over)), hash: "#/rooms/living" });
      return find(app, "hm-room-page");
    };
    it("target comes from roomLine, never from room.target", async () => {
      const held = await page({ house: houseHoldView({ celsius: 16 }) });
      expect(deepText(find(held, ".head .target"))).toBe(
        en["panel.card.target"].replace("{target}", formatTemperature(16, "en")),
      );
    });
    it('text parts are separated by " · "', async () => {
      const thermostat = { kind: "override", target: 22, rule: "manual" } as const;
      const changed = await page({ thermostat: { ...thermostat, origin: { source: "api" } } });
      expect(deepText(find(changed, ".head .line"))).toContain(
        `${en["panel.line.until_cancel"]} · ${en["panel.line.origin.api"]}`,
      );
    });

    describe("With a problem of the room", () => {
      const gone = problemView({
        kind: "room_no_temperature",
        subject: { kind: "room", id: "living" },
        name: "Living room",
      });
      it("says it as the room's card does", async () => {
        const state = { ...house(), problems: [gone] };
        const { app } = await openPage(undefined, state);
        expect(deepText(find(app, "hm-room-page", ".problem-text"))).toBe(
          problemText(gone, state, translator("en")),
        );
      });
      it("says nothing without one", async () => {
        const { app } = await openPage();
        expect(maybe(app, "hm-room-page", ".problem-text")).toBeUndefined();
      });
    });

    describe("With a house mode that sets the target", () => {
      const vacation = houseHoldView({ mode: "vacation", celsius: 8 });
      const open = () => {
        const mode = { mode: "vacation", reason: "forced", forced: true } as const;
        const state = { ...house(living({ house: vacation })), houseMode: houseView(mode) };
        return openPage(undefined, state);
      };
      it("says why, and links to where it is changed", async () => {
        const { app } = await open();
        const why = find(app, "hm-room-page", ".why");
        expect(deepText(why)).toBe("The house is in Vacation, set by hand. Change house mode");
        expect(find(why, "a").getAttribute("href")).toBe("#/seasons/house");
      });
      it("says nothing of it on the schedule", async () => {
        const { app } = await openPage();
        expect(maybe(app, "hm-room-page", ".why")).toBeUndefined();
      });
    });

    describe("Room managed, its change not yet on the valve", () => {
      it("says it is not on the valve yet", async () => {
        const pending = await page({ sync: "pending" });
        expect(deepText(find(pending, ".head .delivery"))).toBe(en["panel.line.not_on_valve"]);
      });
    });
  });

  describe("choices (family)", () => {
    describe('With the schedule changed to "work"', () => {
      it("calls roomChoice { kind: schedule, scheduleId: work }", async () => {
        const { app, client } = await openPage();
        pick(choice(app, "schedule"), "work");
        await settled(app);
        expect(client.roomChoice).toHaveBeenCalledWith("living", {
          kind: "schedule",
          scheduleId: "work",
        });
      });
    });

    describe("With change while away set to ignore", () => {
      it("calls roomChoice { kind: house_manual_change, manualChange: ignore }", async () => {
        const { app, client } = await openPage();
        pick(choice(app, "house_manual_change"), "ignore");
        await settled(app);
        expect(client.roomChoice).toHaveBeenCalledWith("living", {
          kind: "house_manual_change",
          manualChange: "ignore",
        });
      });
    });

    describe("With child lock set to Default", () => {
      it("calls roomChoice { kind: child_lock, policy: default }", async () => {
        const { app, client } = await openPage();
        pick(choice(app, "child_lock"), "default");
        await settled(app);
        expect(client.roomChoice).toHaveBeenCalledWith("living", {
          kind: "child_lock",
          policy: "default",
        });
      });
    });

    describe("With a refusal", () => {
      it("shows the error beside that control and restores the shown value", async () => {
        const { app } = await openPage(() => Promise.resolve(fail("store_locked")));
        pick(choice(app, "schedule"), "work");
        await settled(app);
        const error = find(
          app,
          "hm-room-page",
          "hm-room-choices",
          '.choice[data-key="schedule"] .choice-error',
        );
        expect(deepText(error)).toBe(errorText(apiError("store_locked"), translator("en")));
        expect(choice(app, "schedule").value).toBe("home");
        expect(maybe(app, ".toast")).toBeUndefined();
      });
    });

    describe("With another schedule chosen that the room is not on yet", () => {
      const chosen = async () => {
        const panel = await openPage(() => new Promise<Result<void>>(() => undefined));
        pick(choice(panel.app, "schedule"), "work");
        await settled(panel.app);
        return panel;
      };
      it("links to the one it still follows", async () => {
        const { app } = await chosen();
        expect(scheduleLink(app)?.getAttribute("href")).toBe("#/schedules/home");
      });
      it("links to the chosen one once the state says so", async () => {
        const { app, push } = await chosen();
        await push(house(living({ scheduleId: "work", scheduleName: "Work" })));
        expect(scheduleLink(app)?.getAttribute("href")).toBe("#/schedules/work");
      });
    });
  });

  describe("live update", () => {
    describe("With an open select and a state message", () => {
      it("keeps the select open with the person's pending choice", async () => {
        const { app, push } = await openPage(() => new Promise<Result<void>>(() => undefined));
        const select = choice(app, "schedule");
        select.focus();
        pick(select, "work");
        await settled(app);
        await push(house(living({ currentTemperature: 19.8 })));
        expect(deepText(find(app, "hm-room-page", ".temperature"))).toBe(
          formatTemperature(19.8, "en"),
        );
        expect(choice(app, "schedule")).toBe(select);
        expect(select.getRootNode()).toBeInstanceOf(ShadowRoot);
        expect((select.getRootNode() as ShadowRoot).activeElement).toBe(select);
        expect(select.value).toBe("work");
      });
    });
  });
});
