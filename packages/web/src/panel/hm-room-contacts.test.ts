import type { ContactView, ProblemView } from "@heatmaster/core";
import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { contactView, problemView } from "../../test/builders.ts";
import { deepText, find, settled } from "../../test/dom.ts";
import "./hm-room-contacts.ts";

const en = DICTIONARIES.en;
const WINDOW = "ha:binary_sensor.living_window";

afterEach(() => {
  document.body.replaceChildren();
});

async function contacts(
  list: readonly ContactView[],
  problems: readonly ProblemView[] = [],
): Promise<HTMLElement> {
  const element = document.createElement("hm-room-contacts");
  element.contacts = list;
  element.problems = problems;
  element.locked = false;
  element.language = "en";
  document.body.append(element);
  await settled(element);
  return element;
}

describe("hm-room-contacts", () => {
  describe("render", () => {
    describe("With a window open", () => {
      it("shows the window badge", async () => {
        const row = find(await contacts([contactView({ ref: WINDOW, open: true })]), ".contact");
        expect(deepText(find(row, ".badge.window"))).toBe(en["panel.badge.window"]);
      });
    });

    describe("With a window closed", () => {
      it("shows it closed, with its role", async () => {
        const row = find(await contacts([contactView({ ref: WINDOW, open: false })]), ".contact");
        expect(deepText(find(row, ".state"))).toBe(en["panel.contacts.closed"]);
        expect(deepText(find(row, ".role"))).toBe(en["panel.contacts.role.window"]);
      });
    });

    describe("With a contact_battery_low warning for the contact at 14 %", () => {
      it("marks its battery", async () => {
        const row = find(
          await contacts(
            [contactView({ ref: WINDOW, battery: 14 })],
            [
              problemView({
                kind: "contact_battery_low",
                subject: { kind: "sensor", id: WINDOW },
                severity: "warning",
              }),
            ],
          ),
          ".contact",
        );
        const battery = find(row, ".battery");
        expect(deepText(battery)).toBe(en["panel.percent"].replace("{n}", "14"));
        expect(battery.classList.contains("warning")).toBe(true);
      });
    });

    describe("With no battery known", () => {
      it("shows a dash", async () => {
        const row = find(await contacts([contactView({ ref: WINDOW })]), ".contact");
        expect(deepText(find(row, ".battery"))).toBe("–");
      });
    });
  });

  describe("admin at 360 px", () => {
    // That nothing overlaps or leaves the page is layout, checked in the browser pass.
    it("a row's name can shrink, and its role takes a line of its own", async () => {
      const page = window as unknown as { happyDOM: { setViewport(v: { width: number }): void } };
      page.happyDOM.setViewport({ width: 360 });
      const element = document.createElement("hm-room-contacts");
      element.contacts = [contactView({ ref: WINDOW })];
      element.draft = [{ ref: WINDOW, role: "window" }];
      element.locked = false;
      document.body.append(element);
      await settled(element);
      const columns = getComputedStyle(find(element, ".editing .row")).gridTemplateColumns;
      const { gridColumn } = getComputedStyle(find(element, ".editing .role"));
      page.happyDOM.setViewport({ width: 1024 });
      expect(columns).toBe("minmax(0, 1fr) auto auto");
      expect(gridColumn).toBe("1 / -1");
    });
  });
});
