import type { MeView, RawSchedule, StateView } from "@heatmaster/core";
import { vi } from "vitest";
import type { ApiClient } from "../src/api.ts";
import type { RawDocument } from "../src/panel/config-form.ts";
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
  /** The config's other parts: `default_schedule`, `rooms`. */
  config?: RawDocument;
  state?: Partial<StateView>;
  confirm?: PanelOptions["confirm"];
  hash?: string;
  silentHash?: boolean;
  clock?: PanelOptions["clock"];
}>;

/**
 * Mounts the panel on the page of the schedule `work`, on a server that holds the schedules' config
 * and refuses a save made on an older revision. `arrive` sends the state of the config as it is.
 */
export async function mountSchedulePanel(house: ScheduleHouse = {}) {
  const held: { revision: number; config: RawDocument } = {
    revision: 3,
    config: { ...house.config, schedules: house.schedules ?? [WORK] },
  };
  const schedules = (): readonly RawSchedule[] =>
    (held.config.schedules ?? []) as readonly RawSchedule[];
  const state = (over: Partial<StateView> = {}): StateView =>
    stateView({
      revision: held.revision,
      schedules: schedules().map((document) => ({
        id: document.id,
        name: document.name,
        document,
      })),
      ...(typeof held.config.default_schedule === "string"
        ? { defaultScheduleId: held.config.default_schedule }
        : {}),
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
    silentHash: house.silentHash ?? false,
    ...(house.confirm === undefined ? {} : { confirm: house.confirm }),
    ...(house.clock === undefined ? {} : { clock: house.clock }),
    client: {
      config: vi.fn<ApiClient["config"]>(() =>
        Promise.resolve(ok(configView({ revision: held.revision, config: held.config }))),
      ),
      apply: vi.fn<ApiClient["apply"]>((request) => {
        if (request.expectedRevision !== held.revision) {
          return Promise.resolve(fail("revision_conflict"));
        }
        held.config = request.config ?? {};
        held.revision += 1;
        return Promise.resolve(ok(planView({ revision: held.revision })));
      }),
    },
  });
  const { app, client } = panel;
  const apply = client.apply.getMockImplementation();
  if (apply === undefined) throw new Error("the server applies configs");
  return {
    ...panel,
    /** The next save gets a gateway's error for an answer; `applied`: the server did apply it. */
    loseAnswer: (applied: boolean) => {
      client.apply.mockImplementationOnce(async (request) => {
        if (applied) await apply(request);
        return fail("http_502");
      });
    },
    /**
     * The next save on the server's own revision gets a gateway's error and is on its way until
     * the function given back lets it arrive.
     */
    delaySave: () => {
      let arriving: Parameters<ApiClient["apply"]>[0] | undefined = undefined;
      client.apply.mockImplementation((request) => {
        if (request.expectedRevision !== held.revision) return apply(request);
        arriving = request;
        client.apply.mockImplementation(apply);
        return Promise.resolve(fail("http_502"));
      });
      return async () => {
        if (arriving === undefined) throw new Error("no save is on its way");
        await apply(arriving);
      };
    },
    page: () => find(app, "hm-schedule-page") as HTMLElementTagNameMap["hm-schedule-page"],
    /** The schedule as the server holds it. */
    saved: (id = "work") => scheduleIn(held.config, id),
    /** The config as the server holds it. */
    config: () => held.config,
    /** Another admin saves these schedules; no state message comes yet. */
    elsewhere: (...saved: readonly RawSchedule[]) => {
      held.config = { ...held.config, schedules: saved };
      held.revision += 1;
    },
    /** Another admin saves these parts of the config; no state message comes yet. */
    changeElsewhere: (parts: RawDocument) => {
      held.config = { ...held.config, ...parts };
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
