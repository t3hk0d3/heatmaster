import { describe, expect, it, vi } from "vitest";
import { createManualClock } from "../test/manual-clock.ts";
import {
  ROLE_CACHE_MS,
  ROLE_FAILURE_CACHE_MS,
  createRoleResolver,
  type RoleHeaders,
} from "./roles.ts";

type Lookup = (userId: string) => Promise<readonly string[] | undefined>;

const NOBODY: RoleHeaders = {
  listener: undefined,
  userId: undefined,
  userName: undefined,
  displayName: undefined,
  groups: undefined,
};

function headers(over: Partial<RoleHeaders>): RoleHeaders {
  return { ...NOBODY, ...over };
}

/** An ingress request from user `u1` (Ann) with no groups header. */
const INGRESS_NO_GROUPS = headers({
  listener: "ingress",
  userId: "u1",
  userName: "ann",
  displayName: "Ann",
});

function lookupAnswering(groups: readonly string[] | undefined) {
  return vi.fn<Lookup>(() => Promise.resolve(groups));
}

describe("roles", () => {
  describe("viewer", () => {
    describe("With listener password", () => {
      it("is admin, name undefined", async () => {
        const roles = createRoleResolver(undefined, createManualClock(0));
        const viewer = await roles.viewer(
          headers({ listener: "password", userId: "u1", displayName: "Mallory", groups: "x" }),
        );
        expect(viewer).toEqual({ role: "admin", name: undefined });
      });
    });

    describe("With listener ingress, a forged groups header system-admin, and the lookup answering system-users", () => {
      it("is family", async () => {
        const lookup = lookupAnswering(["system-users"]);
        const roles = createRoleResolver(lookup, createManualClock(0));
        const viewer = await roles.viewer({ ...INGRESS_NO_GROUPS, groups: "system-admin" });
        expect(viewer).toEqual({ role: "family", name: "Ann" });
      });
    });

    describe("With listener ingress, a groups header system-users, and the lookup answering system-admin", () => {
      it("is admin with the display name", async () => {
        const lookup = lookupAnswering(["system-users", "system-admin"]);
        const roles = createRoleResolver(lookup, createManualClock(0));
        const viewer = await roles.viewer({ ...INGRESS_NO_GROUPS, groups: "system-users" });
        expect(viewer).toEqual({ role: "admin", name: "Ann" });
      });
    });

    describe("With listener ingress, groups system-admin and no user id", () => {
      it("is family and asks no lookup", async () => {
        const lookup = lookupAnswering(["system-admin"]);
        const roles = createRoleResolver(lookup, createManualClock(0));
        const viewer = await roles.viewer(
          headers({ listener: "ingress", displayName: "Ann", groups: "system-admin" }),
        );
        expect(viewer).toEqual({ role: "family", name: "Ann" });
        expect(lookup).not.toHaveBeenCalled();
      });
    });

    describe("With listener ingress, a user id, and the lookup answering system-admin", () => {
      it("is admin", async () => {
        const lookup = lookupAnswering(["system-users", "system-admin"]);
        const roles = createRoleResolver(lookup, createManualClock(0));
        expect(await roles.viewer(INGRESS_NO_GROUPS)).toEqual({ role: "admin", name: "Ann" });
        expect(lookup).toHaveBeenCalledWith("u1");
      });

      it("asks the lookup once within 10 min for that user", async () => {
        const lookup = lookupAnswering(["system-admin"]);
        const clock = createManualClock(0);
        const roles = createRoleResolver(lookup, clock);
        await roles.viewer(INGRESS_NO_GROUPS);
        clock.advance(ROLE_CACHE_MS - 1);
        expect(await roles.viewer(INGRESS_NO_GROUPS)).toMatchObject({ role: "admin" });
        expect(lookup).toHaveBeenCalledTimes(1);
      });

      it("asks again after 10 min", async () => {
        const lookup = lookupAnswering(["system-admin"]);
        const clock = createManualClock(0);
        const roles = createRoleResolver(lookup, clock);
        await roles.viewer(INGRESS_NO_GROUPS);
        clock.advance(ROLE_CACHE_MS);
        lookup.mockResolvedValue(["system-users"]);
        expect(await roles.viewer(INGRESS_NO_GROUPS)).toMatchObject({ role: "family" });
        expect(lookup).toHaveBeenCalledTimes(2);
      });
    });

    describe("With the lookup answering undefined (link down, user unlisted or inactive)", () => {
      it("is family", async () => {
        const roles = createRoleResolver(lookupAnswering(undefined), createManualClock(0));
        expect(await roles.viewer(INGRESS_NO_GROUPS)).toEqual({ role: "family", name: "Ann" });
      });

      it("asks no new lookup within 30 s", async () => {
        const lookup = lookupAnswering(undefined);
        const clock = createManualClock(0);
        const roles = createRoleResolver(lookup, clock);
        await roles.viewer(INGRESS_NO_GROUPS);
        clock.advance(ROLE_FAILURE_CACHE_MS - 1);
        lookup.mockResolvedValue(["system-admin"]);
        expect(await roles.viewer(INGRESS_NO_GROUPS)).toMatchObject({ role: "family" });
        expect(lookup).toHaveBeenCalledTimes(1);
      });

      it("asks again after 30 s", async () => {
        const lookup = lookupAnswering(undefined);
        const clock = createManualClock(0);
        const roles = createRoleResolver(lookup, clock);
        await roles.viewer(INGRESS_NO_GROUPS);
        clock.advance(ROLE_FAILURE_CACHE_MS);
        lookup.mockResolvedValue(["system-admin"]);
        expect(await roles.viewer(INGRESS_NO_GROUPS)).toMatchObject({ role: "admin" });
        expect(lookup).toHaveBeenCalledTimes(2);
      });
    });

    describe("With the lookup rejecting", () => {
      it("is family", async () => {
        const lookup = vi.fn<Lookup>(() => Promise.reject(new Error("link down")));
        const roles = createRoleResolver(lookup, createManualClock(0));
        expect(await roles.viewer(INGRESS_NO_GROUPS)).toEqual({ role: "family", name: "Ann" });
      });

      it("asks no new lookup within 30 s", async () => {
        const lookup = vi.fn<Lookup>(() => Promise.reject(new Error("link down")));
        const clock = createManualClock(0);
        const roles = createRoleResolver(lookup, clock);
        await roles.viewer(INGRESS_NO_GROUPS);
        clock.advance(ROLE_FAILURE_CACHE_MS - 1);
        lookup.mockResolvedValue(["system-admin"]);
        expect(await roles.viewer(INGRESS_NO_GROUPS)).toMatchObject({ role: "family" });
        expect(lookup).toHaveBeenCalledTimes(1);
      });

      it("asks again after 30 s", async () => {
        const lookup = vi.fn<Lookup>(() => Promise.reject(new Error("link down")));
        const clock = createManualClock(0);
        const roles = createRoleResolver(lookup, clock);
        await roles.viewer(INGRESS_NO_GROUPS);
        clock.advance(ROLE_FAILURE_CACHE_MS);
        lookup.mockResolvedValue(["system-admin"]);
        expect(await roles.viewer(INGRESS_NO_GROUPS)).toMatchObject({ role: "admin" });
        expect(lookup).toHaveBeenCalledTimes(2);
      });
    });

    describe("With a lookup answering only after 30 s and failing", () => {
      it("asks no new lookup within 30 s of the failure", async () => {
        let fail: () => void = () => undefined;
        const lookup = lookupAnswering(undefined).mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              fail = () => {
                resolve(undefined);
              };
            }),
        );
        const clock = createManualClock(0);
        const roles = createRoleResolver(lookup, clock);
        const first = roles.viewer(INGRESS_NO_GROUPS);
        clock.advance(ROLE_FAILURE_CACHE_MS);
        fail();
        await first;
        clock.advance(ROLE_FAILURE_CACHE_MS - 1);
        expect(await roles.viewer(INGRESS_NO_GROUPS)).toMatchObject({ role: "family" });
        expect(lookup).toHaveBeenCalledTimes(1);
      });
    });

    describe("With two requests of one user at once", () => {
      it("asks the lookup once", async () => {
        let answer: (groups: readonly string[]) => void = () => undefined;
        const lookup = vi.fn<Lookup>(
          () =>
            new Promise((resolve) => {
              answer = resolve;
            }),
        );
        const roles = createRoleResolver(lookup, createManualClock(0));
        const first = roles.viewer(INGRESS_NO_GROUPS);
        const second = roles.viewer(INGRESS_NO_GROUPS);
        answer(["system-admin"]);
        expect(await Promise.all([first, second])).toEqual([
          { role: "admin", name: "Ann" },
          { role: "admin", name: "Ann" },
        ]);
        expect(lookup).toHaveBeenCalledTimes(1);
      });
    });

    describe("With no lookup (no HA link)", () => {
      it("is family", async () => {
        const roles = createRoleResolver(undefined, createManualClock(0));
        expect(await roles.viewer(INGRESS_NO_GROUPS)).toEqual({ role: "family", name: "Ann" });
      });
    });

    describe("With no listener header", () => {
      it("is family", async () => {
        const lookup = lookupAnswering(["system-admin"]);
        const roles = createRoleResolver(lookup, createManualClock(0));
        const viewer = await roles.viewer(
          headers({ userId: "u1", displayName: "Ann", groups: "system-admin" }),
        );
        expect(viewer).toMatchObject({ role: "family" });
        expect(lookup).not.toHaveBeenCalled();
      });
    });

    describe('With listener "other"', () => {
      it("is family", async () => {
        const lookup = lookupAnswering(["system-admin"]);
        const roles = createRoleResolver(lookup, createManualClock(0));
        const viewer = await roles.viewer(
          headers({ listener: "other", userId: "u1", displayName: "Ann", groups: "system-admin" }),
        );
        expect(viewer).toMatchObject({ role: "family" });
        expect(lookup).not.toHaveBeenCalled();
      });
    });
  });
});
