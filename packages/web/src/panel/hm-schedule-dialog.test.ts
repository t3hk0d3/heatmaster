import type { RawSchedule, RoomView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient, Result } from "../api.ts";
import { DICTIONARIES } from "../i18n.ts";
import { fail, ok, planView, roomView } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import { unmountPanels } from "../../test/panel.ts";
import { WORK, mountSchedulePanel } from "../../test/schedule-panel.ts";
import type { ScheduleHouse } from "../../test/schedule-panel.ts";
import { deepActive } from "./modal.ts";
import { emit } from "./panel-events.ts";
import type { ScheduleAction } from "./panel-events.ts";

const en = DICTIONARIES.en;

afterEach(() => {
  unmountPanels();
  vi.restoreAllMocks();
});

const schedule = (id: string, name: string): RawSchedule => ({ ...WORK, id, name });
const HOME = schedule("home", "Home");
const OLD = schedule("old", "Old");

/** What the state says of a room's schedule is wrong on purpose: only the config counts. */
const room = (roomId: string, name: string): RoomView =>
  roomView({ roomId, name, scheduleId: "nowhere" });
const ROOMS = [room("attic", "Attic"), room("bath", "Bath"), room("cellar", "Cellar")];

/** The attic follows the default (Home), the bath is on Work and the cellar on Old. */
const HOUSE: ScheduleHouse = {
  hash: "#/schedules",
  schedules: [HOME, WORK, OLD],
  config: {
    settings: { language: "en" },
    default_schedule: "home",
    rooms: {
      attic: { heat_request: "count" },
      bath: { schedule: "work", heat_request: "ignore" },
      cellar: { schedule: "old" },
    },
  },
  state: { rooms: ROOMS },
};

async function open(
  action: ScheduleAction,
  scheduleId: string | undefined,
  house: ScheduleHouse = {},
) {
  const panel = await mountSchedulePanel({ ...HOUSE, ...house });
  const { app, client } = panel;
  const at = (...path: readonly string[]) => maybe(app, "hm-schedule-dialog", ...path);
  const need = (...path: readonly string[]) => find(app, "hm-schedule-dialog", ...path);
  const ask = async (): Promise<void> => {
    emit(find(app, "hm-schedules"), "hm-schedule-action", { action, scheduleId });
    await settled(app);
  };
  await ask();
  return {
    ...panel,
    ask,
    at,
    need,
    text: () => deepText(need("dialog")),
    names: () => findAll(app, "hm-schedule-dialog", ".room-name").map(deepText),
    button: () => need("button.confirm") as HTMLButtonElement,
    confirm: async () => {
      need("button.confirm").click();
      await settled(app);
    },
    type: async (name: string) => {
      const input = need("input.name") as HTMLInputElement;
      input.value = name;
      input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      await settled(app);
    },
    row: (roomId: string) => deepText(need(`label[data-room="${roomId}"]`)),
    box: (roomId: string) => need(`label[data-room="${roomId}"] input`) as HTMLInputElement,
    toggle: async (roomId: string) => {
      need(`label[data-room="${roomId}"] input`).click();
      await settled(app);
    },
    sent: () => client.apply.mock.calls.length,
    notice: () => deepText(find(app, ".saved-region")),
  };
}

/** Opens the action from its row's menu, as a person does. */
async function openFromMenu(action: ScheduleAction, id: string, house: ScheduleHouse = {}) {
  const panel = await mountSchedulePanel({ ...HOUSE, ...house });
  const { app } = panel;
  const click = async (...path: readonly string[]): Promise<void> => {
    const target = find(app, ...path);
    target.focus();
    target.click();
    await settled(app);
  };
  const options = `.schedule[data-id="${id}"] button.options`;
  await click("hm-schedules", options);
  await click("hm-schedules", `.menu button[data-action="${action}"]`);
  return {
    ...panel,
    options: () => maybe(app, "hm-schedules", options),
    confirm: () => click("hm-schedule-dialog", "button.confirm"),
    active: () => deepActive(document),
  };
}

/** The server refuses, as the core does, a config that `wrong` finds wrong. */
function refuse(
  { client }: Awaited<ReturnType<typeof open>>,
  issue: Readonly<{ path: string; code: string; message: string }>,
  wrong: (schedules: readonly RawSchedule[]) => boolean,
): void {
  const apply = client.apply.getMockImplementation();
  if (apply === undefined) throw new Error("the server applies configs");
  client.apply.mockImplementation(async (request) => {
    const schedules = (request.config?.schedules ?? []) as readonly RawSchedule[];
    // The answer to an old revision comes first.
    if (!wrong(schedules) || request.expectedRevision === 3) return apply(request);
    return fail("config_invalid", { issues: [issue] });
  });
}

const entries = (config: Readonly<Record<string, unknown>>) =>
  config.rooms as Readonly<Record<string, Readonly<Record<string, unknown>>>>;

type Opening = readonly [
  action: ScheduleAction,
  id: string | undefined,
  house?: ScheduleHouse,
  name?: string,
];
const of = (...opening: Opening): Opening => opening;

describe("hm-schedule-dialog", () => {
  describe("new", () => {
    describe('With the name "Guests"', () => {
      it("saves it with id guests and opens its page", async () => {
        const { app, type, confirm, saved, hash, at, notice, arrive } = await open(
          "new",
          undefined,
        );
        await type(" Guests ");
        await confirm();
        expect(saved("guests")).toEqual({
          id: "guests",
          name: "Guests",
          week: [
            {
              days: "all",
              temperature: { "00:00": "eco", "07:00": "comfort", "22:00": "eco" },
            },
          ],
        });
        expect(hash.get()).toBe("#/schedules/guests");
        expect(at("dialog")).toBeUndefined();
        expect(notice()).toBe("Saved · new schedule “Guests”");
        // No state holds it yet.
        expect(maybe(app, ".not-found")).toBeUndefined();
        expect(deepText(find(app, "hm-schedule-page", "h2"))).toBe("Guests");
        expect(deepActive(document)).toBe(find(app, "hm-schedule-page", "h2"));
        await arrive();
        expect(deepText(find(app, "hm-schedule-page", "h2"))).toBe("Guests");
        expect(deepActive(document)).toBe(find(app, "hm-schedule-page", "h2"));
      });

      it("leaves the default schedule and every room as they are", async () => {
        const { type, confirm, config } = await open("new", undefined);
        const { rooms } = config();
        await type("Guests");
        await confirm();
        expect(config().rooms).toEqual(rooms);
        expect(config().default_schedule).toBe("home");
      });
    });

    describe("With the browser's event of the new address still to come", () => {
      it("opens its page at once and gives it the focus", async () => {
        const { app, type, confirm } = await open("new", undefined, { silentHash: true });
        await type("Guests");
        await confirm();
        expect(deepActive(document)).toBe(find(app, "hm-schedule-page", "h2"));
      });
    });

    describe("With news of something else before a state holds it", () => {
      it("does not read the config again each time", async () => {
        const { type, confirm, status, client } = await open("new", undefined);
        await type("Guests");
        await confirm();
        const reads = client.config.mock.calls.length;
        await status("lost");
        await status("live");
        expect(client.config).toHaveBeenCalledTimes(reads);
      });
    });

    describe("With another one made before a state holds the first", () => {
      it("opens the second one's page, and the list has both", async () => {
        const { app, ask, type, confirm, hash } = await open("new", undefined);
        await type("Guests");
        await confirm();
        hash.set("#/schedules");
        await settled(app);
        await ask();
        await type("Study");
        await confirm();
        expect(maybe(app, ".not-found")).toBeUndefined();
        expect(deepText(find(app, "hm-schedule-page", "h2"))).toBe("Study");
        hash.set("#/schedules");
        await settled(app);
        const ids = findAll(app, "hm-schedules", ".schedule").map((row) => row.dataset.id);
        expect(ids).toEqual(expect.arrayContaining(["guests", "study"]));
      });
    });

    describe("With an older state after it is saved", () => {
      it("keeps its page open", async () => {
        const { app, type, confirm, push, client } = await open("new", undefined);
        const before = await client.state();
        if (!before.ok) throw new Error("the state is read");
        await type("Guests");
        await confirm();
        await push({ ...before.value });
        expect(maybe(app, ".not-found")).toBeUndefined();
        expect(maybe(app, "hm-schedule-page")).toBeDefined();
      });
    });

    describe("With it deleted elsewhere before a state holds it", () => {
      it("says that there is no such schedule", async () => {
        const { app, type, confirm, elsewhere, arrive } = await open("new", undefined);
        await type("Guests");
        await confirm();
        elsewhere(HOME, WORK, OLD);
        await arrive();
        expect(deepText(find(app, ".not-found"))).toContain("“Guests”");
      });
    });

    describe("With a name another schedule has in other letter case", () => {
      it("says so and does not save", async () => {
        const { type, confirm, need, at, sent } = await open("new", undefined);
        await type("wORK");
        // It may be half typed ("Workshop"), so it is not called wrong yet.
        expect(at(".field-error")).toBeUndefined();
        await confirm();
        expect(deepText(need(".field-error"))).toBe("Another schedule is named “Work”.");
        expect(sent()).toBe(0);
        await type("Workshop");
        expect(at(".field-error")).toBeUndefined();
      });
    });

    describe("With a name of more than 64 characters", () => {
      it("says so and does not save", async () => {
        const { type, confirm, need, sent } = await open("new", undefined);
        await type("é".repeat(65));
        await confirm();
        expect(deepText(need(".field-error"))).toBe(en["panel.schedule_dialog.name_invalid"]);
        expect(sent()).toBe(0);
      });
    });

    describe("With a name of exactly 64 characters", () => {
      it("saves it", async () => {
        const { type, confirm, config, at } = await open("new", undefined);
        await type("é".repeat(64));
        await confirm();
        expect(at("dialog")).toBeUndefined();
        expect(config().schedules).toContainEqual(
          expect.objectContaining({ name: "é".repeat(64) }),
        );
      });
    });

    describe("With a control character in the name", () => {
      it("says so and does not save", async () => {
        const { type, confirm, need, sent } = await open("new", undefined);
        await type("Gue\u0007sts");
        await confirm();
        expect(deepText(need(".field-error"))).toBe(en["panel.schedule_dialog.name_invalid"]);
        expect(sent()).toBe(0);
      });
    });

    describe("With no name", () => {
      it("cannot be saved", async () => {
        const { type, button } = await open("new", undefined);
        expect(button().disabled).toBe(true);
        await type("  ");
        expect(button().disabled).toBe(true);
      });
    });

    describe("With no schedule in the config (Review Focus 4)", () => {
      const first: ScheduleHouse = { schedules: [], config: {} };
      it("says that every room will follow it, and saves it as the default", async () => {
        const { type, confirm, text, names, config } = await open("new", undefined, first);
        expect(text()).toContain(en["panel.schedule_dialog.first"]);
        expect(names()).toEqual(["Attic", "Bath", "Cellar"]);
        await type("Everyday");
        await confirm();
        expect(config().default_schedule).toBe("everyday");
      });

      describe("With another schedule made the default elsewhere before the confirmation", () => {
        it("saves nothing and no longer says that the rooms will follow it", async () => {
          const { type, confirm, text, changeElsewhere, config, at } = await open(
            "new",
            undefined,
            first,
          );
          await type("Everyday");
          changeElsewhere({ schedules: [HOME], default_schedule: "home" });
          await confirm();
          expect(config().schedules).toEqual([HOME]);
          expect(at(".changed-elsewhere")).toBeDefined();
          expect(text()).not.toContain(en["panel.schedule_dialog.first"]);
          await confirm();
          expect(config().default_schedule).toBe("home");
          expect(config().schedules).toHaveLength(2);
        });
      });
    });

    describe("With 64 schedules", () => {
      it("says that no more can be added", async () => {
        const schedules = Array.from({ length: 64 }, (_, i) =>
          i === 0 ? HOME : schedule(`s${String(i)}`, `S${String(i)}`),
        );
        const { text, at } = await open("new", undefined, { schedules });
        expect(text()).toContain(en["panel.schedule_dialog.full"]);
        expect(at("button.confirm")).toBeUndefined();
        expect(at("input.name")).toBeUndefined();
      });
    });

    describe("With the same name saved elsewhere before the confirmation", () => {
      it("does not save, and says that the name is taken", async () => {
        const { type, confirm, need, elsewhere, config } = await open("new", undefined);
        await type("Guests");
        elsewhere(HOME, WORK, OLD, { ...schedule("guests", "Guests"), child_lock: "off" });
        await confirm();
        await confirm();
        expect(config().schedules).toHaveLength(4);
        expect(deepText(need(".field-error"))).toContain("Guests");
      });
    });

    describe("With the name taken elsewhere under another id before the confirmation", () => {
      it("says in words who has the name, and sends it no more", async () => {
        const dialog = await open("new", undefined);
        const { type, confirm, need, at, elsewhere, sent, saved } = dialog;
        const issue = { path: "schedules[4].name", code: "name_duplicate", message: "taken" };
        refuse(
          dialog,
          issue,
          (schedules) => schedules.filter(({ name }) => name === "Guests").length > 1,
        );
        await type("Guests");
        elsewhere(HOME, WORK, OLD, schedule("visit", "Guests"));
        await confirm();
        expect(deepText(need(".field-error"))).toBe("Another schedule is named “Guests”.");
        expect(at(".error")).toBeUndefined();
        const before = sent();
        await confirm();
        expect(sent()).toBe(before);
        await type("Friends");
        await confirm();
        expect(saved("friends")).toBeDefined();
        expect(saved("visit")).toBeDefined();
      });
    });

    describe("With 64 schedules reached elsewhere before the confirmation", () => {
      it("says that no more can be added", async () => {
        const dialog = await open("new", undefined);
        const { type, confirm, text, at, elsewhere } = dialog;
        const issue = { path: "schedules", code: "too_many", message: "at most 64" };
        refuse(dialog, issue, (schedules) => schedules.length > 64);
        await type("Guests");
        const more = Array.from({ length: 63 }, (_, i) => schedule(`s${String(i)}`, String(i)));
        elsewhere(HOME, ...more);
        await confirm();
        expect(text()).toContain(en["panel.schedule_dialog.full"]);
        expect(at("button.confirm")).toBeUndefined();
      });
    });

    describe("With an address of a schedule that is not there", () => {
      it.each([
        ["another", "Guests", "guests"],
        ["the same", "Gone", "gone"],
      ])("opens the page of the new one (%s id)", async (_what, name, id) => {
        const { app, type, confirm, hash } = await open("new", undefined, {
          hash: "#/schedules/gone",
        });
        expect(maybe(app, ".not-found")).toBeDefined();
        await type(name);
        await confirm();
        expect(hash.get()).toBe(`#/schedules/${id}`);
        expect(maybe(app, ".not-found")).toBeUndefined();
        expect(deepText(find(app, "hm-schedule-page", "h2"))).toBe(name);
        expect(deepActive(document)).toBe(find(app, "hm-schedule-page", "h2"));
      });
    });

    describe("With the id of a schedule just deleted, before a state comes", () => {
      it("opens the page of the new one", async () => {
        const { app, ask, type, confirm, elsewhere } = await open("new", undefined);
        elsewhere(HOME, WORK);
        find(app, "hm-schedule-dialog", "button.close").click();
        await settled(app);
        await ask();
        await type("OLD!");
        await confirm();
        expect(deepText(find(app, "hm-schedule-page", "h2"))).toBe("OLD!");
      });
    });

    describe("With Enter in the name", () => {
      it("saves it", async () => {
        const { app, type, need, saved } = await open("new", undefined);
        await type("Guests");
        need("input.name").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
        await settled(app);
        expect(saved("guests")).toBeDefined();
      });
    });
  });

  describe("duplicate", () => {
    it("copies the weeks and settings under a new id and name, with no room", async () => {
      const full: RawSchedule = {
        ...WORK,
        seasons: { summer: "default" },
        house_modes: { away: 16.5 },
        child_lock: "always",
      };
      const { type, confirm, saved, config, hash, notice } = await open("duplicate", "work", {
        schedules: [HOME, full, OLD],
      });
      const { rooms } = config();
      await type("Work 2");
      await confirm();
      expect(saved("work2")).toEqual({ ...full, id: "work2", name: "Work 2" });
      expect(saved("work")).toEqual(full);
      expect(config().rooms).toEqual(rooms);
      expect(hash.get()).toBe("#/schedules");
      expect(notice()).toBe("Saved · copy “Work 2”");
    });

    describe("With its source deleted elsewhere before the confirmation", () => {
      it("saves nothing and says that it is gone", async () => {
        const { type, confirm, text, at, elsewhere, config } = await open("duplicate", "work");
        await type("Work 2");
        elsewhere(HOME, OLD);
        await confirm();
        expect(config().schedules).toEqual([HOME, OLD]);
        expect(text()).toContain(en["panel.schedule.gone"]);
        expect(at("button.confirm")).toBeUndefined();
      });
    });
  });

  describe("rename", () => {
    it("changes the name and keeps the id", async () => {
      const { type, confirm, saved, need, button, config } = await open("rename", "work");
      expect((need("input.name") as HTMLInputElement).value).toBe("Work");
      expect(button().disabled).toBe(true);
      const { rooms } = config();
      await type("Office");
      await confirm();
      expect(saved("work")).toEqual({ ...WORK, name: "Office" });
      expect(config().rooms).toEqual(rooms);
    });

    describe("With only the letter case changed", () => {
      it("saves it", async () => {
        const { type, confirm, saved } = await open("rename", "work");
        await type("WORK");
        await confirm();
        expect(saved("work")?.name).toBe("WORK");
      });
    });

    describe("With it renamed elsewhere before the confirmation", () => {
      it("saves nothing, shows the new name, keeps the typed one and asks again", async () => {
        const { type, confirm, saved, elsewhere, need, text } = await open("rename", "work");
        await type("Office");
        elsewhere(HOME, schedule("work", "Study"), OLD);
        await confirm();
        expect(saved("work")?.name).toBe("Study");
        expect(text()).toContain("Rename “Study”");
        expect((need("input.name") as HTMLInputElement).value).toBe("Office");
        expect(deepActive(document)).toBe(need(".changed-elsewhere"));
        await confirm();
        expect(saved("work")?.name).toBe("Office");
      });
    });

    describe("With another part of the config changed elsewhere", () => {
      it("applies it over and keeps the other change", async () => {
        const { type, confirm, saved, changeElsewhere, config } = await open("rename", "work");
        await type("Office");
        changeElsewhere({ presets: { comfort: 21 } });
        await confirm();
        expect(saved("work")?.name).toBe("Office");
        expect(config().presets).toEqual({ comfort: 21 });
      });
    });
  });

  describe("assign", () => {
    describe("With a room checked and another unchecked", () => {
      it("saves both in one apply", async () => {
        const { toggle, confirm, config, sent, button } = await open("assign", "work");
        expect(button().disabled).toBe(true);
        await toggle("cellar");
        await toggle("bath");
        await confirm();
        expect(sent()).toBe(1);
        expect(config().rooms).toEqual({
          attic: { heat_request: "count" },
          bath: { heat_request: "ignore" },
          cellar: { schedule: "work" },
        });
      });
    });

    describe("With a room checked and unchecked again", () => {
      it("has nothing to save", async () => {
        const { toggle, button } = await open("assign", "work");
        await toggle("cellar");
        expect(button().disabled).toBe(false);
        await toggle("cellar");
        expect(button().disabled).toBe(true);
      });
    });

    describe("With a room that follows the default, on the default schedule", () => {
      it("shows it checked and locked, and says where to change it", async () => {
        const { box, text } = await open("assign", "home");
        expect(box("attic").checked).toBe(true);
        expect(box("attic").disabled).toBe(true);
        expect(box("bath").checked).toBe(false);
        expect(box("bath").disabled).toBe(false);
        expect(text()).toContain(en["panel.schedule_dialog.locked"]);
      });
    });

    describe("With a room that has its own key for the default schedule", () => {
      it("shows it checked and locked too", async () => {
        const { box } = await open("assign", "home", {
          config: { default_schedule: "home", rooms: { bath: { schedule: "home" } } },
        });
        expect(box("bath").checked).toBe(true);
        expect(box("bath").disabled).toBe(true);
      });
    });

    describe("With a room on this schedule, not the default", () => {
      it("names the default schedule as where unchecking moves it", async () => {
        const { row, toggle, text } = await open("assign", "work");
        expect(row("bath")).toContain("Now on “Work”");
        expect(row("bath")).toContain("“Home”");
        await toggle("bath");
        expect(row("bath")).toContain("Moves from “Work” to “Home”");
        expect(text()).not.toContain(en["panel.schedule_dialog.locked"]);
      });
    });

    describe("With a room on another schedule", () => {
      it("names that schedule in its row", async () => {
        const { row, toggle } = await open("assign", "work");
        expect(row("cellar")).toContain("Now on “Old”");
        expect(row("attic")).toContain("Now on “Home”");
        await toggle("cellar");
        expect(row("cellar")).toContain("Moves from “Old” to “Work”");
      });
    });

    describe("With another room changed elsewhere", () => {
      it("applies it over and keeps the other change", async () => {
        const { toggle, confirm, changeElsewhere, config } = await open("assign", "work");
        await toggle("cellar");
        changeElsewhere({ rooms: { ...entries(config()), attic: { schedule: "old" } } });
        await confirm();
        expect(entries(config()).attic).toEqual({ schedule: "old" });
        expect(entries(config()).cellar).toEqual({ schedule: "work" });
      });
    });

    describe("With the default schedule changed elsewhere before the confirmation", () => {
      it("saves nothing, names the new default and asks again", async () => {
        const { toggle, confirm, changeElsewhere, config, row } = await open("assign", "work");
        await toggle("bath");
        changeElsewhere({ default_schedule: "old" });
        await confirm();
        expect(entries(config()).bath?.schedule).toBe("work");
        expect(row("bath")).toContain("Moves from “Work” to “Old”");
        await confirm();
        expect(entries(config()).bath?.schedule).toBeUndefined();
      });

      it("locks an unchecked room when this schedule is the new default", async () => {
        const { toggle, confirm, changeElsewhere, box, button } = await open("assign", "work");
        await toggle("bath");
        changeElsewhere({ default_schedule: "work" });
        await confirm();
        expect(box("bath").checked).toBe(true);
        expect(box("bath").disabled).toBe(true);
        expect(button().disabled).toBe(true);
      });
    });
  });

  describe("default", () => {
    const two: ScheduleHouse = {
      config: { default_schedule: "home", rooms: { cellar: { schedule: "old" } } },
    };

    describe("With two rooms that follow the default", () => {
      it("names them as moving to this schedule before saving", async () => {
        const { names, text, confirm, config } = await open("default", "work", two);
        expect(names()).toEqual(["Attic", "Bath"]);
        expect(text()).toContain("move from “Home” to “Work”");
        const { rooms } = config();
        await confirm();
        expect(config().default_schedule).toBe("work");
        expect(config().rooms).toEqual(rooms);
      });
    });

    describe("With a third room put on the default elsewhere before the confirmation", () => {
      it("saves nothing, names all three and asks again", async () => {
        const { names, confirm, changeElsewhere, config, at } = await open("default", "work", two);
        changeElsewhere({ rooms: {} });
        await confirm();
        expect(config().default_schedule).toBe("home");
        expect(names()).toEqual(["Attic", "Bath", "Cellar"]);
        expect(at(".changed-elsewhere")).toBeDefined();
        await confirm();
        expect(config().default_schedule).toBe("work");
      });

      it("does not take the second click of a double click for the new answer", async () => {
        const { app, need, changeElsewhere, config } = await open("default", "work", two);
        changeElsewhere({ rooms: {} });
        for (const detail of [1, 2]) {
          need("button.confirm").dispatchEvent(new MouseEvent("click", { detail }));
          await settled(app);
        }
        expect(config().default_schedule).toBe("home");
      });
    });

    describe("With the schedule renamed elsewhere before the confirmation", () => {
      it("saves nothing, shows the new name and asks again", async () => {
        const { confirm, elsewhere, config, text } = await open("default", "work", two);
        elsewhere(HOME, schedule("work", "Study"), OLD);
        await confirm();
        expect(config().default_schedule).toBe("home");
        expect(text()).toContain("move from “Home” to “Study”");
      });
    });

    describe("With no room that follows the default", () => {
      it("says that no room moves", async () => {
        const { names, text } = await open("default", "work", {
          state: { rooms: [room("cellar", "Cellar")] },
        });
        expect(names()).toEqual([]);
        expect(text()).toContain(en["panel.schedule_dialog.none_move"]);
      });
    });

    describe("With it made the default elsewhere before the confirmation", () => {
      it("says that it is the default and does not offer it", async () => {
        const { confirm, changeElsewhere, text, at } = await open("default", "work", two);
        changeElsewhere({ default_schedule: "work" });
        await confirm();
        expect(text()).toContain(en["panel.schedules.is_default"]);
        expect(at("button.confirm")).toBeUndefined();
      });
    });
  });

  describe("delete", () => {
    const unused: ScheduleHouse = { config: { default_schedule: "home", rooms: {} } };

    describe("With an unused schedule", () => {
      it("removes it after the confirmation", async () => {
        const { confirm, saved, config, notice, text } = await open("delete", "old", unused);
        expect(text()).toContain("Delete “Old”");
        expect(saved("old")).toBeDefined();
        await confirm();
        expect(config().schedules).toEqual([HOME, WORK]);
        expect(notice()).toBe("Saved · schedule “Old” deleted");
      });
    });

    describe("With an unused room entry that still names it", () => {
      it("names the entry and does not offer Delete", async () => {
        const { text, at } = await open("delete", "old", {
          config: { default_schedule: "home", rooms: { pantry: { schedule: "old" } } },
        });
        expect(text()).toContain(en["panel.schedule_dialog.used_by_entries"]);
        expect(text()).toContain("pantry");
        expect(at("button.confirm")).toBeUndefined();
      });
    });

    describe("With a room that still uses it in the config", () => {
      it("names the room and does not offer Delete", async () => {
        const { names, text, at } = await open("delete", "old");
        expect(text()).toContain(en["panel.schedule_dialog.used_by_rooms"]);
        expect(names()).toEqual(["Cellar"]);
        expect(at("button.confirm")).toBeUndefined();
      });
    });

    describe.each([
      ["a room put on it", { rooms: { cellar: { schedule: "old" } } }, "Cellar"],
      ["an unused entry put on it", { rooms: { pantry: { schedule: "old" } } }, "pantry"],
      ["it made the default", { default_schedule: "old" }, en["panel.schedules.is_default"]],
    ])("With %s elsewhere before the confirmation", (_what, parts, why) => {
      it("deletes nothing, says why and does not offer Delete", async () => {
        const { confirm, changeElsewhere, saved, text, at, sent } = await open(
          "delete",
          "old",
          unused,
        );
        changeElsewhere(parts);
        await confirm();
        expect(saved("old")).toBeDefined();
        expect(sent()).toBe(1);
        expect(text()).toContain(why);
        expect(at("button.confirm")).toBeUndefined();
      });
    });

    describe("With it renamed elsewhere before the confirmation", () => {
      it("deletes nothing, shows the new name and asks again", async () => {
        const { confirm, elsewhere, saved, text } = await open("delete", "old", unused);
        elsewhere(HOME, WORK, schedule("old", "Guests"));
        await confirm();
        expect(saved("old")).toBeDefined();
        expect(text()).toContain("Delete “Guests”");
        await confirm();
        expect(saved("old")).toBeUndefined();
      });
    });

    describe("With it gone from the config before the confirmation", () => {
      it("says that it is done, and not who did it: that may be this person", async () => {
        const { confirm, elsewhere, text, need, at } = await open("delete", "old", unused);
        elsewhere(HOME, WORK);
        await confirm();
        expect(deepText(need(".changed-elsewhere"))).toBe(
          en["panel.schedule_dialog.already_saved"],
        );
        expect(text()).not.toContain(en["panel.schedule.gone"]);
        expect(at("button.confirm")).toBeUndefined();
      });
    });
  });

  describe("a save that found the config changed elsewhere", () => {
    const told = async (
      action: ScheduleAction,
      id: string,
      change: (dialog: Awaited<ReturnType<typeof open>>) => void,
      prepare: (dialog: Awaited<ReturnType<typeof open>>) => Promise<void> = () =>
        Promise.resolve(),
    ) => {
      const dialog = await open(action, id, {
        config: { default_schedule: "home", rooms: {} },
      });
      await prepare(dialog);
      change(dialog);
      await dialog.confirm();
      return deepText(dialog.need(".changed-elsewhere"));
    };

    describe("With something left to confirm", () => {
      it("says that nothing was saved and asks to check and confirm again", async () => {
        const text = await told("default", "work", ({ changeElsewhere }) => {
          changeElsewhere({ rooms: { attic: { schedule: "old" } } });
        });
        expect(text).toContain(en["panel.schedule_dialog.changed_elsewhere"]);
        expect(text).toContain(en["panel.schedule_dialog.check_again"]);
      });
    });

    describe("With nothing left to confirm", () => {
      it("does not ask to confirm again", async () => {
        const text = await told("delete", "old", ({ changeElsewhere }) => {
          changeElsewhere({ rooms: { attic: { schedule: "old" } } });
        });
        expect(text).toBe(en["panel.schedule_dialog.changed_elsewhere"]);
      });
    });

    describe("With exactly what was asked for there", () => {
      it.each([
        ["gone", "delete", () => ({ schedules: [HOME, WORK] })],
        ["already the default", "default", () => ({ default_schedule: "old" })],
      ] as const)("says that it is saved (%s)", async (_what, action, parts) => {
        const text = await told(action, "old", ({ changeElsewhere }) => {
          changeElsewhere(parts());
        });
        expect(text).toBe(en["panel.schedule_dialog.already_saved"]);
      });

      it("says that it is saved (already that name)", async () => {
        const text = await told(
          "rename",
          "old",
          ({ elsewhere }) => {
            elsewhere(HOME, WORK, schedule("old", "Office"));
          },
          ({ type }) => type("Office"),
        );
        expect(text).toBe(en["panel.schedule_dialog.already_saved"]);
      });
    });
  });

  describe("a save whose answer is lost although it reached the server", () => {
    const CHANGED = en["panel.schedule_dialog.changed_elsewhere"];
    const NOT_THERE = en["panel.schedule_dialog.not_there"];
    const EARLIER = en["panel.schedule_dialog.earlier_saved"];
    const MAYBE = en["panel.schedule_dialog.maybe_saved"];
    const SAVED = en["panel.schedule_dialog.already_saved"];

    /** Presses the button; the server saves, and its answer never comes. */
    const lose = async (dialog: Awaited<ReturnType<typeof open>>): Promise<void> => {
      const apply = dialog.client.apply.getMockImplementation();
      if (apply === undefined) throw new Error("the server applies configs");
      dialog.client.apply.mockImplementationOnce(async (request) => {
        await apply(request);
        return fail("network");
      });
      await dialog.confirm();
    };
    const wrong = ({ need }: Awaited<ReturnType<typeof open>>) => deepText(need(".error"));
    const told = ({ need }: Awaited<ReturnType<typeof open>>) =>
      deepText(need(".changed-elsewhere"));

    describe("Before the next press", () => {
      it("says that nothing answered and that the change may already be saved", async () => {
        const dialog = await open("rename", "work");
        await dialog.type("Office");
        await lose(dialog);
        expect(wrong(dialog)).toBe(`${en["error.network"]} ${MAYBE}`);
      });
      it("still says that it may be saved once another name is typed", async () => {
        const dialog = await open("new", undefined);
        await dialog.type("Office");
        await lose(dialog);
        await dialog.type("Study");
        expect(wrong(dialog)).toBe(MAYBE);
      });
    });

    describe("With the change set back by someone else since", () => {
      const setBack = async (action: ScheduleAction, id: string | undefined) => {
        const dialog = await open(action, id, {
          schedules: [HOME, WORK, OLD, schedule("spare", "Spare")],
        });
        const before = dialog.config();
        if (["new", "rename", "duplicate"].includes(action)) await dialog.type("Office");
        if (action === "assign") await dialog.toggle("cellar");
        await lose(dialog);
        const asked = dialog.config();
        expect(asked).not.toEqual(before);
        dialog.changeElsewhere(before);
        await dialog.confirm();
        return { ...dialog, before, asked };
      };
      const ACTIONS = [
        ["rename", "work"],
        ["assign", "work"],
        ["default", "work"],
        ["delete", "spare"],
        ["new", undefined],
        ["duplicate", "work"],
      ] as const;
      it.each(ACTIONS)("does not undo that on the second press (%s)", async (action, id) => {
        const { config, before } = await setBack(action, id);
        expect(config()).toEqual(before);
      });
      it.each(ACTIONS)("says that it is not there, and asks again (%s)", async (action, id) => {
        const dialog = await setBack(action, id);
        const again = en["panel.schedule_dialog.check_again"];
        expect(told(dialog)).toBe(`${NOT_THERE} ${again}`);
      });
      it.each(ACTIONS)("saves it when that is confirmed (%s)", async (action, id) => {
        const { config, confirm, asked } = await setBack(action, id);
        await confirm();
        expect(config()).toEqual(asked);
      });
    });

    describe("With another name typed after the save went through", () => {
      const renamed = async (action: ScheduleAction, id: string | undefined) => {
        const dialog = await open(action, id);
        await dialog.type("Office");
        await lose(dialog);
        await dialog.type("Study");
        await dialog.confirm();
        return dialog;
      };
      const ADDING = [
        ["new", undefined],
        ["duplicate", "work"],
      ] as const;
      it.each(ADDING)("says that the first schedule was created (%s)", async (action, id) => {
        const created = en["panel.schedule_dialog.earlier_created"].replace("{name}", "Office");
        expect(told(await renamed(action, id))).toBe(
          `${created} ${en["panel.schedule_dialog.create_another"]}`,
        );
      });
      it.each(ADDING)("adds no second one unasked (%s)", async (action, id) => {
        const { saved } = await renamed(action, id);
        expect(saved("study")).toBeUndefined();
      });
      it.each(ADDING)("adds the second one when that is confirmed (%s)", async (action, id) => {
        const { saved, confirm } = await renamed(action, id);
        await confirm();
        expect([saved("office")?.name, saved("study")?.name]).toEqual(["Office", "Study"]);
      });
      it("says that the earlier name is saved (rename)", async () => {
        expect(told(await renamed("rename", "work"))).toContain(EARLIER);
      });
      it("says so of the one that went through when two attempts got no answer", async () => {
        const dialog = await open("new", undefined);
        await dialog.type("Office");
        await lose(dialog);
        await dialog.type("Study");
        await lose(dialog);
        await dialog.confirm();
        expect(told(dialog)).toContain("“Office”");
      });
    });

    describe("A save without an answer, and the thing is there exactly as asked", () => {
      it.each([
        ["new", undefined],
        ["rename", "work"],
        ["default", "work"],
        ["delete", "spare"],
      ] as const)("says that it is saved (%s)", async (action, id) => {
        const dialog = await open(action, id, {
          schedules: [HOME, WORK, schedule("spare", "Spare")],
        });
        if (action === "new" || action === "rename") await dialog.type("Office");
        await lose(dialog);
        await dialog.confirm();
        expect(told(dialog)).toBe(SAVED);
      });
      it("does not call the person's own delete someone else's", async () => {
        const dialog = await open("delete", "spare", {
          schedules: [HOME, WORK, schedule("spare", "Spare")],
        });
        await lose(dialog);
        await dialog.confirm();
        expect(dialog.at(".gone")).toBeUndefined();
      });
      it("does not call the new schedule's own name taken, and offers no second one", async () => {
        const dialog = await open("new", undefined);
        await dialog.type("Office");
        await lose(dialog);
        await dialog.confirm();
        expect(dialog.at(".field-error")).toBeUndefined();
        expect(dialog.at("button.confirm")).toBeUndefined();
      });
      it("says so no longer once another name is typed", async () => {
        const dialog = await open("rename", "work");
        await dialog.type("Office");
        await lose(dialog);
        await dialog.confirm();
        expect(told(dialog)).toBe(SAVED);
        await dialog.type("Study");
        expect(dialog.at(".changed-elsewhere")).toBeUndefined();
      });
    });

    describe("With the thing there, and not as asked", () => {
      it("says that the change is not there, not that nothing was saved", async () => {
        const dialog = await open("rename", "work");
        await dialog.type("Office");
        await lose(dialog);
        dialog.elsewhere(HOME, schedule("work", "Workshop"), OLD);
        await dialog.confirm();
        expect(told(dialog)).toContain(NOT_THERE);
        expect(told(dialog)).not.toContain(CHANGED);
      });
    });

    describe("A conflict, then an attempt without an answer", () => {
      it("does not say any more that nothing was saved", async () => {
        const dialog = await open("rename", "work");
        await dialog.type("Office");
        dialog.elsewhere(HOME, schedule("work", "Workshop"), OLD);
        await dialog.confirm();
        expect(told(dialog)).toContain(CHANGED);
        await lose(dialog);
        expect(dialog.at(".changed-elsewhere")).toBeUndefined();
      });
    });

    describe("A refusal while it is not known", () => {
      it("says beside it that the earlier attempt may be saved", async () => {
        const dialog = await open("rename", "work");
        await dialog.type("Office");
        await lose(dialog);
        dialog.client.apply.mockResolvedValueOnce(fail("store_locked"));
        await dialog.confirm();
        expect(wrong(dialog)).toBe(`${en["error.store_locked"]} ${MAYBE}`);
      });
    });

    describe('"It is not there", then a refusal', () => {
      it("shows the refusal alone", async () => {
        const dialog = await open("rename", "work");
        await dialog.type("Office");
        await lose(dialog);
        dialog.elsewhere(HOME, schedule("work", "Workshop"), OLD);
        await dialog.confirm();
        expect(told(dialog)).toContain(NOT_THERE);
        dialog.client.apply.mockResolvedValueOnce(fail("store_locked"));
        await dialog.confirm();
        expect(dialog.at(".changed-elsewhere")).toBeUndefined();
        expect(deepText(dialog.need(".error"))).toBe(en["error.store_locked"]);
      });
    });

    describe("A revision conflict whose config read fails", () => {
      it("does not say on the next attempt that the change may already be saved", async () => {
        const dialog = await open("rename", "work");
        await dialog.type("Office");
        dialog.elsewhere(HOME, schedule("work", "Workshop"), OLD);
        dialog.client.config.mockResolvedValueOnce(fail("network"));
        await dialog.confirm();
        expect(deepText(dialog.need(".error"))).toBe(en["error.network"]);
        await dialog.confirm();
        expect(told(dialog)).toContain(CHANGED);
        expect(told(dialog)).not.toContain(NOT_THERE);
      });
    });

    describe("With a change elsewhere after that was said", () => {
      it("says that nothing was saved, as every later try had its answer", async () => {
        const dialog = await open("rename", "work");
        await dialog.type("Office");
        await lose(dialog);
        await dialog.confirm();
        await dialog.type("Study");
        dialog.elsewhere(HOME, schedule("work", "Workshop"), OLD);
        await dialog.confirm();
        expect(told(dialog)).toContain(CHANGED);
        expect(told(dialog)).not.toContain(NOT_THERE);
      });
    });

    describe("With the dialog closed and opened again", () => {
      it("says that nothing was saved", async () => {
        const dialog = await open("rename", "work");
        await dialog.type("Office");
        await lose(dialog);
        dialog.need("button.close").click();
        await settled(dialog.app);
        await dialog.ask();
        await dialog.type("Study");
        dialog.elsewhere(HOME, schedule("work", "Workshop"), OLD);
        await dialog.confirm();
        expect(told(dialog)).toContain(CHANGED);
      });
    });
  });

  describe("its schedule deleted elsewhere while a save is in flight", () => {
    const deleted = async (answer: Awaited<ReturnType<ApiClient["apply"]>>) => {
      let give: (result: typeof answer) => void = () => undefined;
      const dialog = await open("rename", "work");
      await dialog.type("Office");
      dialog.client.apply.mockReturnValueOnce(
        new Promise((resolve) => {
          give = resolve;
        }),
      );
      await dialog.confirm();
      dialog.elsewhere(HOME, OLD);
      await dialog.arrive();
      give(answer);
      await settled(dialog.app);
      return dialog;
    };

    it("stays open and says that nothing was saved, until it is closed", async () => {
      const { app, at, need, text, arrive } = await deleted(fail("revision_conflict"));
      const told = (): void => {
        expect(text()).toContain(en["panel.schedule_dialog.changed_elsewhere"]);
        expect(text()).toContain(en["panel.schedule.gone"]);
        expect(text()).toContain("Rename “Work”");
      };
      told();
      expect(deepActive(document)).toBe(need(".changed-elsewhere"));
      await arrive();
      told();
      need("button.close").click();
      await settled(app);
      expect(at("dialog")).toBeUndefined();
      expect(deepActive(document)).toBeDefined();
    });

    it("stays open with a refusal", async () => {
      const { need } = await deleted(fail("network"));
      expect(deepText(need(".error"))).toContain(en["error.network"]);
    });
  });

  describe("a lost connection", () => {
    const FIRST: ScheduleHouse = { schedules: [], config: {} };

    describe.each([
      ["default", "work", {}],
      ["new", undefined, FIRST],
    ] as const)("With rooms that follow the default moving (%s)", (action, id, house) => {
      it("cannot be confirmed, says why, and can be once the state is here again", async () => {
        const dialog = await open(action, id, house);
        const { app, status, push, button, at, need, names, sent, client } = dialog;
        const before = await client.state();
        if (!before.ok) throw new Error("the state is read");
        if (action === "new") await dialog.type("Everyday");
        expect(button().disabled).toBe(false);
        await status("lost");
        expect(button().disabled).toBe(true);
        expect(deepText(need(".offline"))).toBe(en["panel.schedule_dialog.offline"]);
        // The rooms that joined meanwhile come with the first state after it.
        await status("live");
        expect(button().disabled).toBe(true);
        await push({ ...before.value, rooms: [...ROOMS, room("den", "Den")] });
        expect(button().disabled).toBe(false);
        expect(at(".offline")).toBeUndefined();
        expect(names()).toContain("Den");
        expect(sent()).toBe(0);
        await dialog.confirm();
        expect(maybe(app, "hm-schedule-dialog", "dialog")).toBeUndefined();
      });
    });

    describe("With a change found elsewhere before it", () => {
      it("asks to confirm again only while that can be done", async () => {
        const { need, confirm, changeElsewhere, status, push, client } = await open(
          "default",
          "work",
        );
        changeElsewhere({ rooms: { bath: { schedule: "old" } } });
        await confirm();
        const again = en["panel.schedule_dialog.check_again"];
        expect(deepText(need(".changed-elsewhere"))).toContain(again);
        await status("lost");
        expect(deepText(need(".changed-elsewhere"))).toBe(
          en["panel.schedule_dialog.changed_elsewhere"],
        );
        await status("live");
        const state = await client.state();
        if (!state.ok) throw new Error("the state is read");
        await push({ ...state.value });
        expect(deepText(need(".changed-elsewhere"))).toContain(again);
      });
    });

    it("does not let Enter create the house's first schedule", async () => {
      const { app, type, status, need, sent } = await open("new", undefined, FIRST);
      await type("Everyday");
      await status("lost");
      need("input.name").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      await settled(app);
      expect(sent()).toBe(0);
    });

    it("hands the focus of the disabled button on", async () => {
      const { status, button, need } = await open("default", "work");
      button().focus();
      await status("lost");
      expect(deepActive(document)).toBe(need("h2"));
    });

    it("leaves what moves no unnamed room as it is", async () => {
      const added = await open("new", undefined);
      await added.type("Guests");
      await added.status("lost");
      expect(added.button().disabled).toBe(false);
      unmountPanels();
      const assigned = await open("assign", "work");
      await assigned.toggle("cellar");
      await assigned.status("lost");
      expect(assigned.button().disabled).toBe(false);
      expect(assigned.at(".offline")).toBeUndefined();
    });
  });

  describe("the notice while writes are held", () => {
    const held = async (
      action: ScheduleAction,
      id: string | undefined,
      house: ScheduleHouse = {},
      name = "",
    ) => {
      const dialog = await open(action, id, {
        ...house,
        state: { rooms: ROOMS, ...house.state, held: true },
      });
      if (name !== "") await dialog.type(name);
      if (action === "assign") await dialog.toggle("cellar");
      await dialog.confirm();
      return dialog.notice();
    };

    it.each([
      ["assign", of("assign", "work")],
      ["default", of("default", "work")],
      ["the first new", of("new", undefined, { schedules: [], config: {} }, "Everyday")],
    ] as const)("says that nothing was sent yet when a room moved (%s)", async (_what, args) => {
      expect(await held(...args)).toContain(en["panel.saved.unsent"]);
    });

    it.each([
      ["another new", of("new", undefined, {}, "Guests")],
      [
        "default that no room follows",
        of("default", "work", { state: { rooms: [room("cellar", "Cellar")] } }),
      ],
    ] as const)("does not say it when none did (%s)", async (_what, args) => {
      const notice = await held(...args);
      expect(notice).toContain("Saved");
      expect(notice).not.toContain(en["panel.saved.unsent"]);
    });
  });

  describe("Escape", () => {
    it("closes it and saves nothing", async () => {
      const { app, type, need, at, sent } = await open("rename", "work");
      await type("Office");
      need("input.name").dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
      await settled(app);
      expect(at("dialog")).toBeUndefined();
      expect(sent()).toBe(0);
    });
  });

  describe("new, rename and duplicate (m7)", () => {
    it.each([
      ["new", undefined],
      ["rename", "work"],
      ["duplicate", "work"],
    ] as const)("open with the focus in the name field: %s", async (action, id) => {
      const { need } = await open(action, id);
      expect(deepActive(document)).toBe(need("input.name"));
    });

    it("leave the focus on Close when it is there before the config is", async () => {
      let answer: () => void = () => undefined;
      const { app, client, ask, need } = await open("rename", "work");
      const config = await client.config();
      need("button.close").click();
      await settled(app);
      client.config.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = () => {
            resolve(config);
          };
        }),
      );
      await ask();
      expect(deepActive(document)).toBe(need("h2"));
      need("button.close").focus();
      answer();
      await settled(app);
      expect(need("input.name")).toBeDefined();
      expect(deepActive(document)).toBe(need("button.close"));
    });
  });

  describe("assign, with ticks changed (m8)", () => {
    const question = en["panel.schedule_dialog.leave_question"];
    const escape = async ({ app, need }: Awaited<ReturnType<typeof open>>) => {
      const key = { key: "Escape", bubbles: true, cancelable: true, composed: true };
      need("h2").dispatchEvent(new KeyboardEvent("keydown", key));
      await settled(app);
    };

    it("Escape does not drop them without a question", async () => {
      const confirm = vi.fn(() => false);
      const dialog = await open("assign", "work", { confirm });
      await dialog.toggle("cellar");
      await escape(dialog);
      expect(confirm).toHaveBeenCalledExactlyOnceWith(question);
      expect(dialog.box("cellar").checked).toBe(true);
    });

    it("closes once the answer is yes, and saves nothing", async () => {
      const dialog = await open("assign", "work", { confirm: () => true });
      await dialog.toggle("cellar");
      await escape(dialog);
      expect(dialog.at("dialog")).toBeUndefined();
      expect(dialog.sent()).toBe(0);
    });

    it("Close and the browser's own close request ask too", async () => {
      const confirm = vi.fn(() => false);
      const { app, need, toggle } = await open("assign", "work", { confirm });
      await toggle("cellar");
      need("button.close").click();
      need("dialog").dispatchEvent(new Event("cancel", { cancelable: true }));
      await settled(app);
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(need("dialog")).toBeDefined();
    });

    it("does not ask with the ticks put back", async () => {
      const confirm = vi.fn(() => false);
      const dialog = await open("assign", "work", { confirm });
      await dialog.toggle("cellar");
      await dialog.toggle("cellar");
      await escape(dialog);
      expect(confirm).not.toHaveBeenCalled();
      expect(dialog.at("dialog")).toBeUndefined();
    });

    it("does not say that they stay where they are after a save without an answer", async () => {
      const confirm = vi.fn(() => false);
      const dialog = await open("assign", "work", { confirm });
      await dialog.toggle("cellar");
      dialog.loseAnswer(true);
      dialog.client.config.mockResolvedValueOnce(fail("network"));
      await dialog.confirm();
      await escape(dialog);
      expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.setup.leave_unanswered"]);
    });
  });

  describe("assign, with an unticked room put on a third schedule elsewhere", () => {
    it("does not call that saved", async () => {
      const dialog = await open("assign", "work");
      await dialog.toggle("bath");
      dialog.changeElsewhere({
        rooms: { ...entries(dialog.config()), bath: { schedule: "old", heat_request: "ignore" } },
      });
      await dialog.confirm();
      expect(deepText(dialog.need(".changed-elsewhere"))).toBe(
        en["panel.schedule_dialog.changed_elsewhere"],
      );
      expect(dialog.row("bath")).toContain("Now on “Old”");
    });
  });

  describe("With what an unanswered save asked for taken back", () => {
    const EARLIER = `${en["panel.schedule_dialog.earlier_saved"]} ${en["panel.schedule_dialog.check_again"]}`;
    const renamed = async (applied: boolean) => {
      const dialog = await open("rename", "work");
      await dialog.type("Office");
      dialog.loseAnswer(applied);
      await dialog.confirm();
      await dialog.type("Work");
      return dialog;
    };
    const assigned = async (applied: boolean) => {
      const dialog = await open("assign", "work");
      await dialog.toggle("cellar");
      dialog.loseAnswer(applied);
      await dialog.confirm();
      await dialog.toggle("cellar");
      return dialog;
    };

    it("rename: says that the earlier name is saved, and takes it back when confirmed", async () => {
      const { button, confirm, need, saved } = await renamed(true);
      expect(button().disabled).toBe(false);
      await confirm();
      expect(deepText(need(".changed-elsewhere"))).toBe(EARLIER);
      await confirm();
      expect(saved("work")?.name).toBe("Work");
    });

    it("assign: says that the rooms were moved, and moves them back when confirmed", async () => {
      const { button, confirm, need, config } = await assigned(true);
      expect(button().disabled).toBe(false);
      await confirm();
      expect(deepText(need(".changed-elsewhere"))).toBe(EARLIER);
      expect(deepText(need(".actions .moving"))).toBe("Rooms that move: Cellar");
      await confirm();
      expect(entries(config()).cellar?.schedule).toBeUndefined();
    });

    it("saves the old value, so that the save on its way can no longer be applied", async () => {
      const dialog = await open("rename", "work");
      await dialog.type("Office");
      const arrives = dialog.delaySave();
      await dialog.confirm();
      await dialog.type("Work");
      await dialog.confirm();
      expect(dialog.at("dialog")).toBeUndefined();
      await arrives();
      expect(dialog.saved("work")?.name).toBe("Work");
    });

    it("says that all is as asked when another change came and that save did not", async () => {
      const dialog = await renamed(false);
      dialog.changeElsewhere({ settings: { language: "ru" } });
      await dialog.confirm();
      expect(deepText(dialog.need(".changed-elsewhere"))).toBe(
        en["panel.schedule_dialog.already_saved"],
      );
      expect(dialog.button().disabled).toBe(true);
    });

    it("does not call it saved when the schedule was deleted meanwhile", async () => {
      const dialog = await renamed(true);
      dialog.elsewhere(HOME, OLD);
      await dialog.confirm();
      expect(deepText(dialog.need(".changed-elsewhere"))).toBe(
        en["panel.schedule_dialog.not_there"],
      );
    });

    it("does not call it saved when the schedule was made the default meanwhile", async () => {
      const dialog = await assigned(false);
      dialog.changeElsewhere({ default_schedule: "work", rooms: {} });
      await dialog.confirm();
      expect(dialog.box("cellar").checked).toBe(true);
      expect(deepText(dialog.need(".changed-elsewhere"))).toBe(
        en["panel.schedule_dialog.not_there"],
      );
    });

    it("does not call a lost taking back an earlier change that is saved", async () => {
      const dialog = await renamed(false);
      dialog.loseAnswer(false);
      await dialog.confirm();
      await dialog.type("Office");
      dialog.changeElsewhere({ settings: { language: "ru" } });
      await dialog.confirm();
      expect(deepText(dialog.need(".changed-elsewhere"))).toBe(
        `${en["panel.schedule_dialog.not_there"]} ${en["panel.schedule_dialog.check_again"]}`,
      );
    });

    it("does not call all of it saved while a room is still to be taken off", async () => {
      const dialog = await assigned(true);
      await dialog.toggle("attic");
      dialog.changeElsewhere({
        rooms: { ...entries(dialog.config()), attic: { heat_request: "count", schedule: "work" } },
      });
      await dialog.confirm();
      expect(deepText(dialog.need(".changed-elsewhere"))).toBe(EARLIER);
      expect(deepText(dialog.need(".actions .moving"))).toBe("Rooms that move: Cellar");
    });

    it("asks before closing, as the rooms may still move", async () => {
      const confirm = vi.fn(() => false);
      const dialog = await open("assign", "work", { confirm });
      await dialog.toggle("cellar");
      dialog.loseAnswer(true);
      await dialog.confirm();
      await dialog.toggle("cellar");
      dialog.need("button.close").click();
      await settled(dialog.app);
      expect(confirm).toHaveBeenCalledExactlyOnceWith(en["panel.setup.leave_unanswered"]);
      expect(dialog.at("dialog")).toBeDefined();
    });

    it("has nothing to save with the name put back after a refusal", async () => {
      const dialog = await open("rename", "work");
      await dialog.type("Office");
      dialog.client.apply.mockResolvedValueOnce(fail("store_locked"));
      await dialog.confirm();
      await dialog.type("Work");
      expect(dialog.button().disabled).toBe(true);
    });
  });

  describe("assign, with rooms that move (m9)", () => {
    it("names them in one line beside Save", async () => {
      const { need, at, toggle } = await open("assign", "work");
      expect(at(".actions .moving")).toBeUndefined();
      await toggle("cellar");
      await toggle("bath");
      expect(deepText(need(".actions .moving"))).toBe("Rooms that move: Bath, Cellar");
      await toggle("bath");
      expect(deepText(need(".actions .moving"))).toBe("Rooms that move: Cellar");
    });
  });

  describe("a refusal", () => {
    it("keeps the dialog open with the reason", async () => {
      const { app, client, confirm, need, at, toggle, box } = await open("assign", "work");
      await toggle("cellar");
      client.apply.mockResolvedValueOnce(
        fail("config_invalid", {
          issues: [{ path: "rooms.cellar.schedule", code: "schedule_unknown", message: "no" }],
        }),
      );
      await confirm();
      const reason = deepText(need(".error"));
      expect(reason).toContain(en["error.config_invalid"]);
      expect(reason).toContain("rooms.cellar.schedule: schedule_unknown — no");
      expect(box("cellar").checked).toBe(true);
      expect(maybe(app, ".toast")).toBeUndefined();
      await confirm();
      expect(at("dialog")).toBeUndefined();
    });

    it("as the role could not be checked promises nothing of the page's changes", async () => {
      const { client, confirm, need, type } = await open("rename", "work");
      await type("Office");
      client.apply.mockResolvedValueOnce(fail("admin_only", { code: "role_unchecked" }));
      await confirm();
      expect(deepText(need(".error"))).toBe(en["error.admin_only.role_unchecked"]);
    });

    it("of the name shows beside it until it is typed anew", async () => {
      const { client, confirm, need, at, type } = await open("rename", "work");
      await type("Office");
      client.apply.mockResolvedValueOnce(
        fail("config_invalid", {
          issues: [{ path: "schedules[1].name", code: "name_duplicate", message: "taken" }],
        }),
      );
      await confirm();
      expect(deepText(need(".field-error"))).toBe("name_duplicate — taken");
      expect(at(".error")).toBeUndefined();
      await type("Offices");
      expect(at(".field-error")).toBeUndefined();
      expect(at(".error")).toBeUndefined();
    });

    it("of a part that the dialog does not show is listed after its introduction", async () => {
      const { client, confirm, need, type } = await open("rename", "work");
      await type("Office");
      client.apply.mockResolvedValueOnce(
        fail("config_invalid", {
          issues: [{ path: "schedules[1].week", code: "week_bad", message: "no" }],
        }),
      );
      await confirm();
      expect(deepText(need(".error"))).toBe(`${en["error.config_invalid"]} week_bad — no`);
    });

    it("is not shown when the dialog opens again", async () => {
      const { app, client, confirm, at, toggle, ask, need } = await open("assign", "work");
      await toggle("cellar");
      client.apply.mockResolvedValueOnce(fail("network"));
      await confirm();
      need("button.close").click();
      await settled(app);
      await ask();
      expect(at("dialog")).toBeDefined();
      expect(at(".error")).toBeUndefined();
    });
  });

  describe("reading the config", () => {
    describe("With an answer not here yet", () => {
      it("offers nothing", async () => {
        let answer: (result: Awaited<ReturnType<ApiClient["config"]>>) => void = () => undefined;
        const panel = await open("delete", "old");
        panel.need("button.close").click();
        await settled(panel.app);
        panel.client.config.mockReturnValueOnce(
          new Promise((resolve) => {
            answer = resolve;
          }),
        );
        await panel.ask();
        expect(panel.at("dialog")).toBeDefined();
        expect(panel.at("button.confirm")).toBeUndefined();
        answer(fail("network"));
        await settled(panel.app);
        expect(deepText(panel.need(".error"))).toBe(en["error.network"]);
        expect(panel.at("button.confirm")).toBeUndefined();
      });
    });

    describe("With the answer to an earlier opening coming late", () => {
      it("is not shown in the one that is open", async () => {
        let late: (result: Awaited<ReturnType<ApiClient["config"]>>) => void = () => undefined;
        const { app, client, ask, need, type } = await open("rename", "work");
        const answer = await client.config();
        client.config.mockReturnValueOnce(
          new Promise((resolve) => {
            late = resolve;
          }),
        );
        need("button.close").click();
        await settled(app);
        await ask();
        need("button.close").click();
        await settled(app);
        await ask();
        await type("Office");
        late(answer);
        await settled(app);
        expect((need("input.name") as HTMLInputElement).value).toBe("Office");
      });
    });
  });

  describe("in flight", () => {
    it("sends once for two presses at once", async () => {
      const { app, toggle, need, sent } = await open("assign", "work");
      await toggle("cellar");
      const button = need("button.confirm");
      button.click();
      button.click();
      await settled(app);
      expect(sent()).toBe(1);
    });

    it("is not closed and sends nothing more", async () => {
      let answer: (result: Result<ReturnType<typeof planView>>) => void = () => undefined;
      const { app, client, toggle, confirm, at, need, button, box, sent } = await open(
        "assign",
        "work",
      );
      await toggle("cellar");
      client.apply.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      await confirm();
      expect(button().disabled).toBe(true);
      expect(box("bath").disabled).toBe(true);
      need("dialog").dispatchEvent(new Event("cancel", { cancelable: true }));
      emit(app, "hm-close-dialog", {});
      await confirm();
      expect(at("dialog")).toBeDefined();
      expect(sent()).toBe(1);
      answer(ok(planView({ revision: 4 })));
      await settled(app);
      expect(at("dialog")).toBeUndefined();
    });
  });

  describe("the focus after a change", () => {
    describe.each([
      ["rename", "work"],
      ["default", "work"],
    ] as const)("%s", (action, id) => {
      it("goes back to the row's menu button", async () => {
        const { app, confirm, options, active, arrive } = await openFromMenu(action, id);
        if (action === "rename") {
          const input = find(app, "hm-schedule-dialog", "input.name") as HTMLInputElement;
          input.value = "Office";
          input.dispatchEvent(new Event("input"));
          await settled(app);
        }
        await confirm();
        expect(maybe(app, "hm-schedule-dialog", "dialog")).toBeUndefined();
        expect(active()).toBe(options());
        await arrive();
        expect(active()).toBe(options());
      });
    });

    describe("delete", () => {
      it("goes to the list's heading once the row is gone", async () => {
        const { app, confirm, active, arrive, options } = await openFromMenu("delete", "old", {
          config: { default_schedule: "home", rooms: {} },
        });
        await confirm();
        expect(active()).toBeDefined();
        await arrive();
        expect(options()).toBeUndefined();
        expect(active()).toBe(find(app, "hm-schedules", "h2"));
      });
    });
  });
});
