import { describe, expect, it } from "vitest";
import { parseRoute, routeHash } from "./router.ts";
import type { Route } from "./router.ts";

describe("router", () => {
  describe("parseRoute", () => {
    describe('With "#/rooms/living"', () => {
      it("gives { tab: room, roomId: living }", () => {
        expect(parseRoute("#/rooms/living")).toEqual({ tab: "room", roomId: "living" });
      });
    });

    describe('With "" or "#/nowhere"', () => {
      it("gives { tab: rooms }", () => {
        expect(parseRoute("")).toEqual({ tab: "rooms" });
        expect(parseRoute("#/nowhere")).toEqual({ tab: "rooms" });
      });
    });

    describe('With an encoded id "#/rooms/a%2Fb"', () => {
      it('gives roomId "a/b"', () => {
        expect(parseRoute("#/rooms/a%2Fb")).toEqual({ tab: "room", roomId: "a/b" });
      });
    });
  });

  describe("routeHash", () => {
    it("round-trips every route", () => {
      const routes: readonly Route[] = [
        { tab: "rooms" },
        { tab: "room", roomId: "living" },
        { tab: "room", roomId: "a/b" },
        { tab: "room", roomId: "kids room #2" },
        { tab: "room", roomId: "детская" },
        { tab: "room", roomId: "100%" },
      ];
      for (const route of routes) expect(parseRoute(routeHash(route))).toEqual(route);
    });
  });
});
