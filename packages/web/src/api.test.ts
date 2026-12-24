import { describe, expect, it } from "vitest";
import { apiBase, createClient, eventsUrl, type ApiClient, type Result } from "./api.ts";
import { apiError } from "../test/builders.ts";

type Call = Readonly<{ url: string; init: RequestInit | undefined }>;

function fakeFetch(answer: () => Response | Promise<Response>): {
  fetchFn: typeof fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetchFn = ((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: typeof input === "string" ? input : "?", init });
    return Promise.resolve(answer());
  }) as typeof fetch;
  return { fetchFn, calls };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("api", () => {
  describe("apiBase", () => {
    describe('With "/"', () => {
      it('returns "/api/"', () => {
        expect(apiBase("/")).toBe("/api/");
      });
    });
    describe('With "/api/hassio_ingress/TOKEN/"', () => {
      it('returns "/api/hassio_ingress/TOKEN/api/"', () => {
        expect(apiBase("/api/hassio_ingress/TOKEN/")).toBe("/api/hassio_ingress/TOKEN/api/");
      });
    });
    describe('With "/x/index.html"', () => {
      it('returns "/x/api/"', () => {
        expect(apiBase("/x/index.html")).toBe("/x/api/");
      });
    });
  });

  describe("eventsUrl", () => {
    describe('With "http://host:8080/"', () => {
      it('returns "ws://host:8080/api/events"', () => {
        expect(eventsUrl("http://host:8080/")).toBe("ws://host:8080/api/events");
      });
    });
    describe('With "https://ha.example/api/hassio_ingress/TOKEN/"', () => {
      it("returns the wss address under the same base", () => {
        expect(eventsUrl("https://ha.example/api/hassio_ingress/TOKEN/")).toBe(
          "wss://ha.example/api/hassio_ingress/TOKEN/api/events",
        );
      });
    });
  });

  describe("createClient", () => {
    describe("state / config", () => {
      it("sends GET to <base>state / <base>config and returns the body as ok", async () => {
        const { fetchFn, calls } = fakeFetch(() => json({ revision: 1 }));
        const client = createClient("/api/", fetchFn);
        const state = await client.state();
        const config = await client.config();
        expect(calls.map((c) => [c.url, c.init?.method])).toEqual([
          ["/api/state", "GET"],
          ["/api/config", "GET"],
        ]);
        expect(state).toEqual({ ok: true, value: { revision: 1 } });
        expect(config.ok).toBe(true);
      });
    });

    describe("preview / apply", () => {
      it("sends POST to <base>config/preview / <base>config with the request as JSON and the JSON content type", async () => {
        const { fetchFn, calls } = fakeFetch(() => json({}));
        const client = createClient("/api/", fetchFn);
        await client.preview({ yaml: "a: 1" });
        await client.apply({ yaml: "a: 1", expectedRevision: 2 });
        expect(calls.map((c) => [c.url, c.init?.method, c.init?.body])).toEqual([
          ["/api/config/preview", "POST", '{"yaml":"a: 1"}'],
          ["/api/config", "POST", '{"yaml":"a: 1","expectedRevision":2}'],
        ]);
        expect(calls[0]?.init?.headers).toEqual({ "Content-Type": "application/json" });
      });
    });

    describe("resume", () => {
      it("sends DELETE /api/rooms/<encoded id>/override and returns ok on 204", async () => {
        const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 204 }));
        const result = await createClient("/api/", fetchFn).resume("a b/c");
        expect([calls[0]?.url, calls[0]?.init?.method]).toEqual([
          "/api/rooms/a%20b%2Fc/override",
          "DELETE",
        ]);
        expect(result.ok).toBe(true);
      });
    });

    describe("setVacation", () => {
      describe("With a range", () => {
        it("posts { from, until } to /api/house/vacation", async () => {
          const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 204 }));
          const result = await createClient("/api/", fetchFn).setVacation(
            "2026-12-20T09:00:00.000Z",
            "2026-12-27T17:00:00.000Z",
          );
          expect([calls[0]?.url, calls[0]?.init?.method, calls[0]?.init?.body]).toEqual([
            "/api/house/vacation",
            "POST",
            '{"from":"2026-12-20T09:00:00.000Z","until":"2026-12-27T17:00:00.000Z"}',
          ]);
          expect(result.ok).toBe(true);
        });
      });
    });

    describe("clearVacation", () => {
      describe("On success", () => {
        it("sends DELETE /api/house/vacation", async () => {
          const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 204 }));
          const result = await createClient("/api/", fetchFn).clearVacation();
          expect([calls[0]?.url, calls[0]?.init?.method]).toEqual([
            "/api/house/vacation",
            "DELETE",
          ]);
          expect(result.ok).toBe(true);
        });
      });
    });

    describe("ignoreEvent", () => {
      describe("With the event the person sees", () => {
        it("posts its title and start to /api/house/vacation/event/ignore", async () => {
          const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 204 }));
          const result = await createClient("/api/", fetchFn).ignoreEvent({
            title: "Vacation in Rome",
            from: 1798153200000,
          });
          expect([calls[0]?.url, calls[0]?.init?.method, calls[0]?.init?.body]).toEqual([
            "/api/house/vacation/event/ignore",
            "POST",
            '{"title":"Vacation in Rome","from":1798153200000}',
          ]);
          expect(result.ok).toBe(true);
        });
      });
    });

    describe("resetThermostats", () => {
      it("sends POST /api/thermostats/reset", async () => {
        const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 204 }));
        await createClient("/api/", fetchFn).resetThermostats();
        expect([calls[0]?.url, calls[0]?.init?.method]).toEqual(["/api/thermostats/reset", "POST"]);
      });
    });

    describe("heatNetworkArmed", () => {
      describe("With a and true", () => {
        it("posts { armed: true } to heat-networks/a/armed", async () => {
          const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 204 }));
          await createClient("/api/", fetchFn).heatNetworkArmed("a", true);
          expect([calls[0]?.url, calls[0]?.init?.method, calls[0]?.init?.body]).toEqual([
            "/api/heat-networks/a/armed",
            "POST",
            '{"armed":true}',
          ]);
        });
      });
      describe("With a 409 answer", () => {
        it("returns the ApiError", async () => {
          const error = apiError("heat_network_no_outputs", { networkId: "a" });
          const { fetchFn } = fakeFetch(() => json(error, 409));
          expect(await createClient("/api/", fetchFn).heatNetworkArmed("a", true)).toEqual({
            ok: false,
            status: 409,
            error,
          });
        });
      });
    });

    describe("hold(true)", () => {
      it('sends POST to <base>hold with {"on":true}', async () => {
        const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 204 }));
        await createClient("/api/", fetchFn).hold(true);
        expect([calls[0]?.url, calls[0]?.init?.body]).toEqual(["/api/hold", '{"on":true}']);
      });
    });

    describe('refresh("z2m:0x00124b0012345678")', () => {
      it("sends POST to <base>valves/z2m%3A0x00124b0012345678/refresh with the body {}", async () => {
        const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 204 }));
        await createClient("/api/", fetchFn).refresh("z2m:0x00124b0012345678");
        expect([calls[0]?.url, calls[0]?.init?.method, calls[0]?.init?.body]).toEqual([
          "/api/valves/z2m%3A0x00124b0012345678/refresh",
          "POST",
          "{}",
        ]);
      });
    });

    describe("restore / forget / importOriginals(true)", () => {
      it('send POST to <base>valves/<id>/restore, <base>valves/<id>/forget, and <base>originals/import with {"acceptEmpty":true}', async () => {
        const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 204 }));
        const client = createClient("/api/", fetchFn);
        await client.restore("z2m:a");
        await client.forget("z2m:a");
        await client.importOriginals(true);
        expect(calls.map((c) => [c.url, c.init?.body])).toEqual([
          ["/api/valves/z2m%3Aa/restore", "{}"],
          ["/api/valves/z2m%3Aa/forget", "{}"],
          ["/api/originals/import", '{"acceptEmpty":true}'],
        ]);
      });
    });

    describe("acceptOriginals", () => {
      it("sends POST to <base>valves/<id>/accept-originals with {}", async () => {
        const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 204 }));
        const client = createClient("/api/", fetchFn);
        await client.acceptOriginals("z2m:a");
        expect(calls.map((c) => [c.url, c.init?.method, c.init?.body])).toEqual([
          ["/api/valves/z2m%3Aa/accept-originals", "POST", "{}"],
        ]);
      });
    });

    describe("For each new method", () => {
      /** [name, the call, method, URL, body]; the body undefined: none is sent. */
      const rows: readonly (readonly [
        string,
        (client: ApiClient) => Promise<Result<unknown>>,
        string,
        string,
        string | undefined,
      ])[] = [
        ["me", (c) => c.me(), "GET", "/api/me", undefined],
        [
          "override",
          (c) =>
            c.override("a b", {
              target: 21.5,
              end: { rule: "timer", until: "2026-12-15T18:00:00Z" },
            }),
          "POST",
          "/api/rooms/a%20b/override",
          '{"target":21.5,"end":{"rule":"timer","until":"2026-12-15T18:00:00Z"}}',
        ],
        [
          "off",
          (c) => c.off("hall", { end: { rule: "manual" } }),
          "POST",
          "/api/rooms/hall/off",
          '{"end":{"rule":"manual"}}',
        ],
        ["heat", (c) => c.heat("hall"), "POST", "/api/rooms/hall/heat", "{}"],
        [
          "roomChoice",
          (c) => c.roomChoice("hall", { kind: "child_lock", policy: "default" }),
          "POST",
          "/api/rooms/hall/choice",
          '{"kind":"child_lock","policy":"default"}',
        ],
        ["season", (c) => c.season("summer"), "POST", "/api/season", '{"season":"summer"}'],
        [
          "houseMode",
          (c) => c.houseMode({ mode: "auto" }),
          "POST",
          "/api/house/mode",
          '{"mode":"auto"}',
        ],
        [
          "houseMode, with how long",
          (c) => c.houseMode({ mode: "away", until: "cleared" }),
          "POST",
          "/api/house/mode",
          '{"mode":"away","until":"cleared"}',
        ],
        [
          "houseChildLock",
          (c) => c.houseChildLock("when_away"),
          "POST",
          "/api/house/child-lock",
          '{"policy":"when_away"}',
        ],
        ["stopWriting", (c) => c.stopWriting(), "POST", "/api/stop-writing", "{}"],
        [
          "entities",
          (c) => c.entities({ domain: "binary_sensor", deviceClass: ["window", "door"] }),
          "GET",
          "/api/ha/entities?domain=binary_sensor&device_class=window%2Cdoor",
          undefined,
        ],
        ["entities (no filter)", (c) => c.entities({}), "GET", "/api/ha/entities", undefined],
        ["areas", (c) => c.areas(), "GET", "/api/ha/areas", undefined],
        ["notifyServices", (c) => c.notifyServices(), "GET", "/api/ha/notify-services", undefined],
        [
          "addRoom",
          (c) => c.addRoom({ valveId: "z2m:0xb2", name: "Study" }),
          "POST",
          "/api/rooms",
          '{"valveId":"z2m:0xb2","name":"Study"}',
        ],
        [
          "addValve",
          (c) => c.addValve("hall", "z2m:0xb2"),
          "POST",
          "/api/rooms/hall/valves",
          '{"valveId":"z2m:0xb2"}',
        ],
        ["resync", (c) => c.resync("hall"), "POST", "/api/resync", '{"roomId":"hall"}'],
        ["resync (every room)", (c) => c.resync(undefined), "POST", "/api/resync", "{}"],
      ];

      it("sends the method, path and body of its route", async () => {
        for (const [name, run, method, url, body] of rows) {
          const { fetchFn, calls } = fakeFetch(() => new Response(null, { status: 204 }));
          expect((await run(createClient("/api/", fetchFn))).ok, name).toBe(true);
          expect([calls[0]?.url, calls[0]?.init?.method, calls[0]?.init?.body], name).toEqual([
            url,
            method,
            body,
          ]);
        }
      });

      it("passes an ApiError through as a failed Result", async () => {
        const error = apiError("ha_link_missing");
        for (const [name, run] of rows) {
          const { fetchFn } = fakeFetch(() => json(error, 409));
          expect(await run(createClient("/api/", fetchFn)), name).toEqual({
            ok: false,
            status: 409,
            error,
          });
        }
      });
    });

    describe("entities", () => {
      describe("With an answer 200", () => {
        it("returns the entity list as ok", async () => {
          const body = { entities: [{ entityId: "sensor.a", name: "A" }] };
          const { fetchFn } = fakeFetch(() => json(body));
          expect(await createClient("/api/", fetchFn).entities({})).toEqual({
            ok: true,
            value: body,
          });
        });
      });
    });

    describe("With an answer 204", () => {
      it("returns ok with no value", async () => {
        const { fetchFn } = fakeFetch(() => new Response(null, { status: 204 }));
        expect(await createClient("/api/", fetchFn).hold(false)).toEqual({
          ok: true,
          value: undefined,
        });
      });
    });

    describe("With an answer 409 holding an ApiError", () => {
      it("returns not ok with status 409 and that error", async () => {
        const error = apiError("revision_conflict", { expected: "1", current: "2" });
        const { fetchFn } = fakeFetch(() => json(error, 409));
        expect(await createClient("/api/", fetchFn).apply({ yaml: "" })).toEqual({
          ok: false,
          status: 409,
          error,
        });
      });
    });

    describe("With an answer 502 holding HTML", () => {
      it("returns not ok with status 502 and code http_502", async () => {
        const { fetchFn } = fakeFetch(
          () => new Response("<html>Bad Gateway</html>", { status: 502 }),
        );
        expect(await createClient("/api/", fetchFn).state()).toEqual({
          ok: false,
          status: 502,
          error: { code: "http_502", message: "", data: {} },
        });
      });
    });

    describe("With fetch rejecting", () => {
      it("returns not ok with status 0 and code network", async () => {
        const fetchFn = (() => Promise.reject(new TypeError("down"))) as typeof fetch;
        expect(await createClient("/api/", fetchFn).state()).toEqual({
          ok: false,
          status: 0,
          error: { code: "network", message: "", data: {} },
        });
      });
    });

    describe("Always", () => {
      it("no method throws", async () => {
        const fetchFn = (() => {
          throw new Error("sync failure");
        }) as typeof fetch;
        const client = createClient("/api/", fetchFn);
        const results = await Promise.all([
          client.state(),
          client.config(),
          client.preview({}),
          client.apply({}),
          client.hold(true),
          client.refresh("a"),
          client.restore("a"),
          client.forget("a"),
          client.importOriginals(false),
        ]);
        expect(results.every((r) => !r.ok && r.error.code === "network")).toBe(true);
      });
    });
  });
});
