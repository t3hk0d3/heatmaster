import type { ValveView } from "@heatmaster/core";
import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { valveView } from "../../test/builders.ts";
import { deepText, find, maybe, settled } from "../../test/dom.ts";
import "./hm-room-valves.ts";

const en = DICTIONARIES.en;
const NOW = Date.UTC(2026, 11, 17, 12);

afterEach(() => {
  document.body.replaceChildren();
});

async function valves(list: readonly ValveView[]): Promise<HTMLElement> {
  const element = document.createElement("hm-room-valves");
  element.valves = list;
  element.language = "en";
  element.nowMs = NOW;
  document.body.append(element);
  await settled(element);
  return element;
}

describe("hm-room-valves", () => {
  describe("render", () => {
    describe("With a valve that has reported nothing", () => {
      it("shows dashes for battery, mode and last heard", async () => {
        const row = find(await valves([valveView()]), ".valve");
        expect(deepText(find(row, ".battery"))).toBe("–");
        expect(deepText(find(row, ".mode"))).toBe("–");
        expect(deepText(find(row, ".heard"))).toBe("–");
      });

      it("says the valve has not reported what it reads", async () => {
        const row = find(await valves([valveView()]), ".valve");
        expect(deepText(find(row, ".reads"))).toBe(en["panel.valves.reads.unknown"]);
      });
    });

    describe("With a valve in sync", () => {
      it("shows the sync state without a reason", async () => {
        const row = find(await valves([valveView({ sync: "in_sync" })]), ".valve");
        expect(deepText(find(row, ".sync"))).toBe(en["sync.in_sync"]);
        expect(maybe(row, ".sync-reason")).toBeUndefined();
      });
    });

    describe("With a battery of 78 %", () => {
      it("shows the percentage", async () => {
        const row = find(await valves([valveView({ battery: 78 })]), ".valve");
        expect(deepText(find(row, ".battery"))).toBe(en["panel.percent"].replace("{n}", "78"));
      });
    });
  });
});
