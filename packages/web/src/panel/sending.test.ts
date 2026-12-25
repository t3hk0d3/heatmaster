import { describe, expect, it } from "vitest";
import { stateView } from "../../test/builders.ts";
import { savesChanges, sendingBlock } from "./sending.ts";

describe("sending", () => {
  describe("sendingBlock", () => {
    describe("Writes held", () => {
      it("is held, whatever the links", () => {
        expect(sendingBlock(stateView({ held: true, links: { z2m: false } }))).toBe("held");
      });
    });
    describe("A transport down or faulted", () => {
      it("is link_down", () => {
        expect(sendingBlock(stateView({ links: { z2m: false, ha: true } }))).toBe("link_down");
        const faulted = stateView({ transportFaults: { z2m: "last_seen_disabled" } });
        expect(sendingBlock(faulted)).toBe("link_down");
      });
    });
    describe("Only the Home Assistant link down", () => {
      it("is undefined: the valves are still written", () => {
        expect(sendingBlock(stateView({ links: { z2m: true, ha: false } }))).toBeUndefined();
      });
    });
  });

  describe("savesChanges", () => {
    describe("The configuration or the saved valve records unreadable", () => {
      it("is false: every change to a room is refused", () => {
        expect(savesChanges(stateView({ configState: "unreadable" }))).toBe(false);
        expect(savesChanges(stateView({ ledgerReadable: false }))).toBe(false);
      });
    });
    describe("Both readable", () => {
      it("is true, also while writes are held or a link is down", () => {
        expect(savesChanges(stateView({ held: true, links: { z2m: false } }))).toBe(true);
      });
    });
  });
});
