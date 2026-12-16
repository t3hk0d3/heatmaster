import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const WEB_DIR = path.resolve(import.meta.dirname, "..");
const PAGES = ["index.html", "classic.html"] as const;

describe("web package", () => {
  describe("vite build", () => {
    describe("On the panel and the classic page", () => {
      let out = "";
      const html = new Map<string, string>();

      beforeAll(async () => {
        out = mkdtempSync(path.join(tmpdir(), "heatmaster-web-"));
        await build({
          root: WEB_DIR,
          logLevel: "silent",
          build: { outDir: out, emptyOutDir: true },
        });
        for (const page of PAGES) html.set(page, readFileSync(path.join(out, page), "utf8"));
      });

      afterAll(() => {
        rmSync(out, { recursive: true, force: true });
      });

      it("emits index.html and classic.html, each with title Heatmaster", () => {
        for (const page of PAGES)
          expect(html.get(page), page).toContain("<title>Heatmaster</title>");
      });

      it('emits them with every script and stylesheet address starting with "./"', () => {
        for (const page of PAGES) {
          const addresses = [
            ...(html.get(page) ?? "").matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]*)"/g),
          ].map((match) => match[1] ?? "");
          expect(addresses.length, page).toBeGreaterThan(0);
          for (const address of addresses) expect(address.startsWith("./"), address).toBe(true);
        }
      });
    });
  });
});
