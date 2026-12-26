/**
 * Who is calling: Caddy marks the listener a request came through (`X-Heatmaster-Listener`,
 * always its own value). Behind ingress the Supervisor names the Home Assistant user with
 * `X-Remote-User-Id`, `-Name` and `-Display-Name`, dropping a browser's copies of those three. It
 * does not drop a browser's `X-Remote-User-Groups` before 2026.10.4, so that header is never
 * trusted: whether an ingress user is an admin is asked of Home Assistant (`config/auth/list`).
 * Anything that is not clearly an admin is family: the resolver fails closed, and says in `checked`
 * when that is for want of an answer.
 */

import type { MeView } from "@heatmaster/core";
import type { Clock } from "./clock.ts";

export type Role = MeView["role"];

/**
 * `name` is the Home Assistant user's display name, else the user name; none on the password
 * listener. `checked` is false only when Home Assistant had to be asked for the role and gave no
 * answer; the role is then family.
 */
export type Viewer = Readonly<{ role: Role; name: string | undefined; checked: boolean }>;

/**
 * The request headers a role is read from; undefined when a header is missing. `groups` is read
 * but never grants a role: an older Supervisor passes a browser's copy through.
 */
export type RoleHeaders = Readonly<{
  listener: string | undefined;
  userId: string | undefined;
  userName: string | undefined;
  displayName: string | undefined;
  groups: string | undefined;
}>;

export type RoleResolver = Readonly<{
  viewer(headers: RoleHeaders): Promise<Viewer>;
  /**
   * The Home Assistant link is back: forgets the lookups that gave no groups and those still open,
   * which were asked over the old connection, so the next request asks again. Groups Home Assistant
   * gave are kept.
   */
  linkBack(): void;
}>;

/** How long what Home Assistant said of a user, no groups included, is used before it is asked again. */
export const ROLE_CACHE_MS = 10 * 60 * 1000;

/**
 * How long a lookup without an answer (link down, refused, timed out) stands as family, so a slow
 * link does not hold every ingress request up.
 */
export const ROLE_FAILURE_CACHE_MS = 30 * 1000;

const ADMIN_GROUP = "system-admin";

type Cached = Readonly<{
  state: "open" | "answered" | "failed";
  at: number;
  groups: Promise<readonly string[] | undefined>;
}>;

/**
 * `lookup` asks Home Assistant for a user's groups (`config/auth/list`); undefined when there is
 * no Home Assistant link, and then nothing to check. An answer of undefined (link down, refused,
 * timed out) or a rejected lookup is family, not checked, and is kept for ROLE_FAILURE_CACHE_MS from
 * when it came; only groups Home Assistant gave can make an admin.
 */
export function createRoleResolver(
  lookup: ((userId: string) => Promise<readonly string[] | undefined>) | undefined,
  clock: Clock,
): RoleResolver {
  const cache = new Map<string, Cached>();

  /** What Home Assistant says of the user; undefined when it could not be asked. */
  function groupsOf(
    ask: NonNullable<typeof lookup>,
    userId: string,
  ): Promise<readonly string[] | undefined> {
    const now = clock.monoMs();
    const kept = cache.get(userId);
    const keepMs = kept?.state === "failed" ? ROLE_FAILURE_CACHE_MS : ROLE_CACHE_MS;
    if (kept !== undefined && now - kept.at < keepMs) return kept.groups;
    // Requests that arrive while the question is open share its answer.
    const groups = ask(userId).catch(() => undefined);
    const entry: Cached = { state: "open", at: now, groups };
    cache.set(userId, entry);
    void groups.then((answer) => {
      // Forgotten meanwhile (`linkBack`), or asked again.
      if (cache.get(userId) !== entry) return;
      cache.set(
        userId,
        answer === undefined
          ? { state: "failed", at: clock.monoMs(), groups }
          : { ...entry, state: "answered" },
      );
    });
    return groups;
  }

  return {
    async viewer(headers) {
      if (headers.listener === "password") return { role: "admin", name: undefined, checked: true };
      if (headers.listener !== "ingress") return { role: "family", name: undefined, checked: true };
      const name = headers.displayName ?? headers.userName;
      // Nobody to ask, or nobody to ask about: no later answer can change this.
      if (lookup === undefined || headers.userId === undefined) {
        return { role: "family", name, checked: true };
      }
      // Only Home Assistant's own list decides: `headers.groups` may be a browser's forgery.
      const groups = await groupsOf(lookup, headers.userId);
      if (groups === undefined) return { role: "family", name, checked: false };
      return { role: groups.includes(ADMIN_GROUP) ? "admin" : "family", name, checked: true };
    },
    linkBack() {
      for (const [userId, kept] of cache) if (kept.state !== "answered") cache.delete(userId);
    },
  };
}
