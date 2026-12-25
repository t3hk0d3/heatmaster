import type { MeView, StateView } from "@heatmaster/core";
import { afterEach, describe, expect, it } from "vitest";
import { DICTIONARIES } from "../i18n.ts";
import { problemView, stateView } from "../../test/builders.ts";
import { deepText, find, maybe, settled } from "../../test/dom.ts";
import "./hm-header.ts";

const en = DICTIONARIES.en;

afterEach(() => {
  document.body.replaceChildren();
});

async function header(state: StateView, me: MeView = { role: "family" }): Promise<HTMLElement> {
  const element = document.createElement("hm-header");
  element.state = state;
  element.me = me;
  element.language = "en";
  document.body.append(element);
  await settled(element);
  return element;
}

describe("hm-header", () => {
  describe("render", () => {
    describe("With a warning and a critical problem", () => {
      it("shows the count in a chip of the worst severity", async () => {
        const element = await header(
          stateView({
            problems: [
              problemView({ severity: "warning", id: "a" }),
              problemView({ severity: "critical", id: "b" }),
            ],
          }),
        );
        const chip = find(element, ".problems");
        expect(deepText(chip)).toBe(en["panel.header.problems"].replace("{n}", "2"));
        expect(chip.classList.contains("critical")).toBe(true);
      });
    });

    describe("With the count pressed", () => {
      it("asks for the list of the problems, for a family member too", async () => {
        const element = await header(stateView({ problems: [problemView()] }));
        let asked = 0;
        element.addEventListener("hm-open-problems", () => (asked += 1));
        const button = find(element, "button.problems");
        expect(button.getAttribute("aria-haspopup")).toBe("dialog");
        button.click();
        expect(asked).toBe(1);
      });
    });

    describe("With no problem", () => {
      it("shows no chip", async () => {
        expect(maybe(await header(stateView()), ".problems")).toBeUndefined();
      });
    });

    describe("With a viewer who has a name", () => {
      it("shows the name and the role", async () => {
        const element = await header(stateView(), { role: "admin", name: "Parent" });
        expect(deepText(find(element, ".viewer"))).toBe(
          en["panel.header.viewer"]
            .replace("{name}", "Parent")
            .replace("{role}", en["panel.role.admin"]),
        );
      });
    });

    describe("With a viewer without a name", () => {
      it("shows the role alone", async () => {
        const element = await header(stateView(), { role: "family" });
        expect(deepText(find(element, ".viewer"))).toBe(en["panel.role.family"]);
      });
    });
  });
});
