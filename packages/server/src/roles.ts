/**
 * Who is calling: Caddy marks the listener a request came through (`X-Heatmaster-Listener`,
 * always its own value). Behind ingress the Supervisor names the Home Assistant user with
 * `X-Remote-User-Id`, `-Name` and `-Display-Name`, dropping a browser's copies of those three. It
 * does not drop a browser's `X-Remote-User-Groups` before 2026.10.4, so that header is never
 * trusted: whether an ingress user is an admin is asked of Home Assistant (`config/auth/list`).
 * Anything that is not clearly an admin is family: the resolver fails closed.
 */

import type { MeView } from "@heatmaster/core";
import type { Clock } from "./clock.ts";

export type Role = MeView["role"];

/** `name` is the Home Assistant user's display name, else the user name; none on the password listener. */
export type Viewer = Readonly<{ role: Role; name: string | undefined }>;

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

export type RoleResolver = Readonly<{ viewer(headers: RoleHeaders): Promise<Viewer> }>;

/** How long the groups Home Assistant gave for a user are used before it is asked again. */
export const ROLE_CACHE_MS = 10 * 60 * 1000;

/**
 * How long a lookup that gave no groups (link down, user unlisted or inactive, refused, timed
 * out) stands as family, so a slow link does not hold every ingress request up.
 */
export const ROLE_FAILURE_CACHE_MS = 30 * 1000;

const ADMIN_GROUP = "system-admin";

type Cached = Readonly<{
  at: number;
  keepMs: number;
  groups: Promise<readonly string[] | undefined>;
}>;

/**
 * `lookup` asks Home Assistant for a user's groups (`config/auth/list`); undefined when there is
 * no Home Assistant link. An answer of undefined (link down, user unlisted or inactive, refused,
 * timed out) or a rejected lookup is family and is kept for ROLE_FAILURE_CACHE_MS from when it came;
 * only groups Home Assistant gave can make an admin.
 */
export function createRoleResolver(
  lookup: ((userId: string) => Promise<readonly string[] | undefined>) | undefined,
  clock: Clock,
): RoleResolver {
  const cache = new Map<string, Cached>();

  function groupsOf(userId: string): Promise<readonly string[] | undefined> {
    if (lookup === undefined) return Promise.resolve(undefined);
    const now = clock.monoMs();
    const kept = cache.get(userId);
    if (kept !== undefined && now - kept.at < kept.keepMs) return kept.groups;
    // Requests that arrive while the question is open share its answer.
    const groups = lookup(userId).catch(() => undefined);
    const entry: Cached = { at: now, keepMs: ROLE_CACHE_MS, groups };
    cache.set(userId, entry);
    void groups.then((answer) => {
      if (answer !== undefined || cache.get(userId) !== entry) return;
      cache.set(userId, { at: clock.monoMs(), keepMs: ROLE_FAILURE_CACHE_MS, groups });
    });
    return groups;
  }

  return {
    async viewer(headers) {
      if (headers.listener === "password") return { role: "admin", name: undefined };
      if (headers.listener !== "ingress") return { role: "family", name: undefined };
      const name = headers.displayName ?? headers.userName;
      // Only Home Assistant's own list decides: `headers.groups` may be a browser's forgery.
      const groups = headers.userId === undefined ? undefined : await groupsOf(headers.userId);
      return { role: groups?.includes(ADMIN_GROUP) === true ? "admin" : "family", name };
    },
  };
}
