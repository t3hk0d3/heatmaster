import type { MeView, RawSchedule, StateView } from "@heatmaster/core";
import { vi } from "vitest";
import type { ApiClient } from "../src/api.ts";
import { scheduleIn } from "../src/panel/schedule-edit.ts";
import {
  configView,
  fail,
  ok,
  planView,
  roomView,
  seasonView,
  stateView,
  valveView,
} from "./builders.ts";
import { find, settled } from "./dom.ts";
import { mountTestPanel } from "./panel.ts";
import type { PanelOptions } from "./panel.ts";

/** The schedule the tests edit: one plan for every day and nothing else set. */
export const WORK: RawSchedule = {
  id: "work",
  name: "Work",
  week: [{ days: "all", temperature: { "00:00": "eco", "07:00": "comfort", "22:00": "eco" } }],
};

export type ScheduleHouse = Readonly<{
  me?: MeView;
  schedules?: readonly RawSchedule[];
  state?: Partial<StateView>;
  confirm?: PanelOptions["confirm"];
  hash?: string;
}>;

/**
 * Mounts the panel on the page of the schedule `work`, on a server that holds the schedules' config
 * and refuses a save made on an older revision. `arrive` sends the state of the config as it is.
 */
export async function mountSchedulePanel(house: ScheduleHouse = {}) {
  const held: { revision: number; schedules: readonly RawSchedule[] } = {
    revision: 3,
    schedules: house.schedules ?? [WORK],
  };
  const state = (over: Partial<StateView> = {}): StateView =>
    stateView({
      revision: held.revision,
      schedules: held.schedules.map((document) => ({
        id: document.id,
        name: document.name,
        document,
      })),
      presets: { comfort: 20, eco: 17, frost: 7, boost: 24 },
      season: seasonView({ season: "winter" }),
      rooms: [
        roomView({ roomId: "bath", name: "Bath", scheduleId: "work", valveIds: ["a"] }),
        roomView({ roomId: "hall", name: "Hall", scheduleId: "work", valveIds: ["b"] }),
      ],
      valves: [
        valveView({ valveId: "a", name: "Bath valve", sync: "in_sync" }),
        valveView({ valveId: "b", name: "Hall valve", sync: "in_sync" }),
      ],
      ...house.state,
      ...over,
    });
  const panel = await mountTestPanel({
    me: house.me ?? { role: "admin" },
    state: state(),
    hash: house.hash ?? "#/schedules/work",
    ...(house.confirm === undefined ? {} : { confirm: house.confirm }),
    client: {
      config: vi.fn<ApiClient["config"]>(() =>
        Promise.resolve(
          ok(configView({ revision: held.revision, config: { schedules: held.schedules } })),
        ),
      ),
      apply: vi.fn<ApiClient["apply"]>((request) => {
        if (request.expectedRevision !== held.revision) {
          return Promise.resolve(fail("revision_conflict"));
        }
        held.schedules = (request.config?.schedules ?? []) as readonly RawSchedule[];
        held.revision += 1;
        return Promise.resolve(ok(planView({ revision: held.revision })));
      }),
    },
  });
  const { app } = panel;
  return {
    ...panel,
    page: () => find(app, "hm-schedule-page") as HTMLElementTagNameMap["hm-schedule-page"],
    /** The schedule as the server holds it. */
    saved: (id = "work") => scheduleIn({ schedules: held.schedules }, id),
    /** Another admin saves these schedules; no state message comes yet. */
    elsewhere: (...schedules: readonly RawSchedule[]) => {
      held.schedules = schedules;
      held.revision += 1;
    },
    arrive: (over: Partial<StateView> = {}) => panel.push(state(over)),
    click: async (...path: readonly string[]) => {
      find(app, "hm-schedule-page", ...path).click();
      await settled(app);
    },
    choose: async (selector: string, value: string) => {
      const select = find(app, "hm-schedule-page", selector) as HTMLSelectElement;
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      await settled(app);
    },
  };
}
