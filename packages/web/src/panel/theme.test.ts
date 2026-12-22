import { html, render } from "lit";
import { afterEach, describe, expect, it } from "vitest";
import { base, theme } from "./theme.ts";

/** The value of each `--hm-…` colour token, in the light scheme or, over it, the dark one. */
function tokens(scheme: "light" | "dark"): ReadonlyMap<string, string> {
  const [light = "", dark = ""] = theme.cssText.split("@media (prefers-color-scheme: dark)");
  const text = scheme === "light" ? light : light + dark;
  return new Map(
    [...text.matchAll(/(--hm-[\w-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1] ?? "", m[2] ?? ""]),
  );
}

/** WCAG relative luminance of `#rrggbb`. */
function luminance(colour: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const part = Number.parseInt(colour.slice(at, at + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light = 0, dark = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const SURFACES = ["--hm-bg", "--hm-surface-1", "--hm-surface-2"] as const;

/** The lowest contrast of `token` on the panel's surfaces. */
function lowest(scheme: "light" | "dark", token: string): number {
  const values = tokens(scheme);
  const of = (name: string): string => {
    const value = values.get(name);
    if (value === undefined) throw new Error(`no ${name}`);
    return value;
  };
  return Math.min(...SURFACES.map((surface) => contrast(of(token), of(surface))));
}

function resize(width: number): void {
  (window as unknown as { happyDOM: { setViewport(v: { width: number }): void } }).happyDOM //
    .setViewport({ width });
}

/** The controls every element draws, under the shared styles. */
function controls(): Readonly<Record<string, HTMLElement>> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  // The page's root stands in for hm-app, whose tokens every element inherits.
  // happy-dom takes a list of media queries as "all of them", so the narrow one stands alone.
  const shared = base.cssText.replace("(pointer: coarse), ", "");
  style.textContent = `${theme.cssText}\n${shared}`;
  const box = document.createElement("div");
  root.append(style, box);
  render(
    html`<button>b</button
      ><select></select
      ><input type="text" />
      <details><summary>s</summary></details>`,
    box,
  );
  const found = [...box.querySelectorAll<HTMLElement>("button, select, input, summary")];
  return Object.fromEntries(found.map((control) => [control.localName, control]));
}

afterEach(() => {
  resize(1024);
  document.body.replaceChildren();
});

describe("theme", () => {
  describe("controls on touch or narrow screens", () => {
    it("buttons, selects, inputs and summary rows are at least 44 px high", () => {
      resize(360);
      const all = Object.entries(controls());
      expect(all).toHaveLength(4);
      for (const [name, control] of all) {
        expect(getComputedStyle(control).minHeight, name).toBe("44px");
      }
      // A touch screen of any width is the same rule; see `controls` for why it is only read here.
      expect(base.cssText).toContain("@media (pointer: coarse), (max-width: 600px)");
    });
  });

  describe("selects and inputs", () => {
    it("share one style and the focus ring", () => {
      const { select, input } = controls();
      if (select === undefined || input === undefined) throw new Error("no controls");
      for (const property of ["background-color", "border-radius", "border", "padding"]) {
        const value = getComputedStyle(select).getPropertyValue(property);
        expect(value, property).not.toBe("");
        expect(getComputedStyle(input).getPropertyValue(property), property).toBe(value);
      }
      const ring = base.cssText.slice(0, base.cssText.indexOf("outline: 2px solid"));
      const selectors = ring.slice(ring.lastIndexOf("}"));
      for (const name of ["button", "select", "input", "textarea", "summary"]) {
        expect(selectors).toContain(`${name}:focus-visible`);
      }
    });
  });

  describe("muted text and control borders", () => {
    it.each(["light", "dark"] as const)("reach 4.5:1 and 3:1 in the %s scheme", (scheme) => {
      expect(lowest(scheme, "--hm-text-muted")).toBeGreaterThanOrEqual(4.5);
      expect(lowest(scheme, "--hm-text-secondary")).toBeGreaterThanOrEqual(4.5);
      expect(lowest(scheme, "--hm-border-control")).toBeGreaterThanOrEqual(3);
    });
  });

  describe("preset colours", () => {
    it.each(["light", "dark"] as const)("reach 3:1 on every surface in the %s scheme", (scheme) => {
      for (const name of ["comfort", "eco", "frost", "boost", "custom"]) {
        expect(lowest(scheme, `--hm-preset-${name}`), name).toBeGreaterThanOrEqual(3);
      }
    });

    it.each(["light", "dark"] as const)(
      "carry a slot's name at 4.5:1 in the %s scheme",
      (scheme) => {
        const values = tokens(scheme);
        const text = values.get("--hm-surface-2") ?? "";
        for (const name of ["comfort", "eco", "frost", "boost", "custom"]) {
          const fill = values.get(`--hm-preset-${name}`) ?? "";
          expect(contrast(fill, text), name).toBeGreaterThanOrEqual(4.5);
        }
      },
    );
  });
});
