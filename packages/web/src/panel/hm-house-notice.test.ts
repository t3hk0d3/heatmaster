import type { MeView, StateView } from "@heatmaster/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { stateView } from "../../test/builders.ts";
import { deepText, find, findAll, maybe, settled } from "../../test/dom.ts";
import "./hm-house-notice.ts";
import type { HmHouseNotice } from "./hm-house-notice.ts";

const en = DICTIONARIES.en;

afterEach(() => {
  document.body.replaceChildren();
});

async function notice(
  state: Partial<StateView>,
  me: MeView = { role: "family" },
): Promise<HmHouseNotice> {
  const element = document.createElement("hm-house-notice");
  element.state = stateView(state);
  element.me = me;
  element.language = "en";
  document.body.append(element);
  await settled(element);
  return element;
}

const lines = (element: HmHouseNotice): readonly string[] =>
  findAll(element, ".line").map((line) => line.dataset.notice ?? "");

describe("hm-house-notice", () => {
  describe("render", () => {
    describe("Everything up", () => {
      it("shows nothing", async () => {
        const element = await notice({ links: { z2m: true, ha: true } });
        expect(deepText(element)).toBe("");
      });
    });

    describe("Writes held", () => {
      it("says changes are saved but not sent, and that only an admin can start again", async () => {
        const element = await notice({ held: true });
        expect(deepText(element)).toBe(en["panel.notice.held"]);
        expect(en["panel.notice.held"]).toMatch(/saved.*not sent.*Only an admin/i);
        expect(maybe(element, ".release")).toBeUndefined();
      });
      it("an admin gets a button that emits hm-release-writes", async () => {
        const element = await notice({ held: true }, { role: "admin" });
        const released = vi.fn();
        element.addEventListener("hm-release-writes", released);
        find(element, ".release").click();
        expect(released).toHaveBeenCalledOnce();
      });
    });

    describe("Broker link down", () => {
      it("says changes are saved and sent when it is back", async () => {
        const element = await notice({ links: { z2m: false, ha: true } });
        expect(deepText(element)).toBe(en["panel.notice.link_down"]);
      });
      it("gives the transport's reason when it names one", async () => {
        const element = await notice({
          links: { z2m: false },
          transportFaults: { z2m: "mqtt_unavailable" },
        });
        expect(deepText(element)).toContain(en["reason.mqtt_unavailable"]);
      });
    });

    describe("Home Assistant link down, rooms frozen, or configuration unreadable", () => {
      it("names the state and what does not work meanwhile", async () => {
        const down = await notice({ house: "frozen", links: { z2m: true, ha: false } });
        expect(deepText(down)).toBe(en["panel.notice.ha_down"]);
        const loading = await notice({ house: "frozen", links: { z2m: true, ha: true } });
        expect(deepText(loading)).toBe(en["panel.notice.frozen"]);
        const unlinked = await notice({ house: "unlinked" });
        expect(deepText(unlinked)).toBe(en["panel.notice.unlinked"]);
        const unreadable = await notice({ configState: "unreadable" });
        expect(deepText(unreadable)).toBe(en["panel.notice.config_unreadable"]);
      });
    });

    describe("Several at once", () => {
      it("one line for each, the worst first", async () => {
        const element = await notice({
          configState: "unreadable",
          held: true,
          house: "frozen",
          links: { z2m: false, ha: false },
        });
        expect(lines(element)).toEqual(["config_unreadable", "held", "link_down", "ha_down"]);
      });
    });
  });
});
