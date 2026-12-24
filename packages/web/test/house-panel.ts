import type { ApiError, MeView, StateView } from "@heatmaster/core";
import { vi } from "vitest";
import type { ApiClient } from "../src/api.ts";
import { valueAt } from "../src/panel/config-form.ts";
import type { RawDocument } from "../src/panel/config-form.ts";
import type { ClientMocks } from "./builders.ts";
import { configView, fail, ok, planView, stateView } from "./builders.ts";
import { find, findAll, maybe, settled } from "./dom.ts";
import { mountTestPanel } from "./panel.ts";
import type { PanelOptions } from "./panel.ts";
import { SETTINGS_SAMPLE, withValue } from "./settings-sample.ts";

export type HouseOptions = Readonly<{
  me?: MeView;
  /** Values of the config, by their path written with dots, over the sample's. */
  config?: Readonly<Record<string, unknown>>;
  state?: Partial<StateView>;
  hash?: string;
  confirm?: PanelOptions["confirm"];
  notifyServices?: ClientMocks["notifyServices"];
}>;

/** The sample with open windows on, so that its window settings can be changed. */
const SAMPLE = withValue(SETTINGS_SAMPLE, "settings.window.enabled", true);

const withValues = (config: RawDocument, values: Readonly<Record<string, unknown>>): RawDocument =>
  Object.entries(values).reduce((now, [path, value]) => withValue(now, path, value), config);

/**
 * Mounts the panel on House settings, on a server that holds the config, refuses a save made on an
 * older revision, and any with `refuse`.
 */
export async function mountHousePanel(house: HouseOptions = {}) {
  const held: { revision: number; config: RawDocument; refusal: ApiError | undefined } = {
    revision: 3,
    config: withValues(SAMPLE, house.config ?? {}),
    refusal: undefined,
  };
  const state = (over: Partial<StateView> = {}): StateView =>
    stateView({
      revision: held.revision,
      links: { z2m: true, ha: true },
      held: valueAt(held.config, ["settings", "hold_writes"]) === true,
      ...house.state,
      ...over,
    });
  /** The server's own change of whether writes are held, which is a revision too. */
  const hold = (on: boolean) => () => {
    held.config = withValue(held.config, "settings.hold_writes", on);
    held.revision += 1;
    return Promise.resolve(ok(undefined));
  };
  const panel = await mountTestPanel({
    me: house.me ?? { role: "admin" },
    state: state(),
    hash: house.hash ?? "#/settings",
    ...(house.confirm === undefined ? {} : { confirm: house.confirm }),
    client: {
      config: vi.fn<ApiClient["config"]>(() =>
        Promise.resolve(ok(configView({ revision: held.revision, config: held.config }))),
      ),
      apply: vi.fn<ApiClient["apply"]>((request) => {
        if (held.refusal !== undefined) {
          return Promise.resolve({ ok: false, status: 400, error: held.refusal });
        }
        if (request.expectedRevision !== held.revision) {
          return Promise.resolve(fail("revision_conflict"));
        }
        held.config = request.config ?? {};
        held.revision += 1;
        return Promise.resolve(ok(planView({ revision: held.revision })));
      }),
      stopWriting: vi.fn<ApiClient["stopWriting"]>(hold(true)),
      hold: vi.fn<ApiClient["hold"]>((on) => hold(on)()),
      ...(house.notifyServices === undefined ? {} : { notifyServices: house.notifyServices }),
    },
  });
  const { app } = panel;
  const page = () => find(app, "hm-house-settings");
  /** The field's row, in whichever group it is; undefined: it is not shown. */
  const shownRow = (id: string): HTMLElement | undefined =>
    findAll(page(), "hm-setting-rows")
      .map((rows) => maybe(rows, `.row[data-field="${id}"]`))
      .find((row) => row !== undefined);
  const row = (id: string): HTMLElement => {
    const found = shownRow(id);
    if (found === undefined) throw new Error(`no row of ${id}`);
    return found;
  };
  const press = async (button: HTMLElement): Promise<void> => {
    button.focus();
    button.click();
    await settled(app);
  };
  return {
    ...panel,
    page,
    row,
    shownRow,
    press,
    input: (id: string) => find(row(id), "input.number") as HTMLInputElement,
    type: async (id: string, text: string) => {
      const field = find(row(id), "input.number") as HTMLInputElement;
      field.focus();
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      field.blur();
      await settled(app);
    },
    choose: async (id: string, value: string) => {
      const select = find(row(id), "select") as HTMLSelectElement;
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      await settled(app);
    },
    turn: async (id: string, on: boolean) => {
      const box = find(row(id), "input.toggle") as HTMLInputElement;
      box.focus();
      box.checked = on;
      box.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      await settled(app);
    },
    save: () => press(find(page(), ".bar .save")),
    /** The config as the server holds it. */
    config: () => held.config,
    saved: (path: string): unknown => valueAt(held.config, path.split(".")),
    /** The server refuses every save from now on with these issues. */
    refuse: (...issues: readonly Readonly<{ path: string; code: string }>[]) => {
      const listed = issues.map((issue) => ({ ...issue, message: "" }));
      held.refusal = { code: "config_invalid", message: "", data: { issues: listed } };
    },
    /** Another admin saves these values; no state message comes yet. */
    elsewhere: (values: Readonly<Record<string, unknown>>) => {
      held.config = withValues(held.config, values);
      held.revision += 1;
    },
    arrive: (over: Partial<StateView> = {}) => panel.push(state(over)),
  };
}
