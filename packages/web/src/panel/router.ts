/** Where the panel is: the Rooms tab, or one room's page (5a shows no other tab, R7). */
export type Route = Readonly<{ tab: "rooms" }> | Readonly<{ tab: "room"; roomId: string }>;

const ROOMS: Route = { tab: "rooms" };

/** `#/rooms/<id>` is a room (its id URI-encoded); anything else, the empty hash included, is Rooms. */
export function parseRoute(hash: string): Route {
  const match = /^#\/rooms\/([^/]+)$/.exec(hash);
  if (match?.[1] === undefined) return ROOMS;
  try {
    return { tab: "room", roomId: decodeURIComponent(match[1]) };
  } catch {
    return ROOMS;
  }
}

export function routeHash(route: Route): string {
  return route.tab === "room" ? `#/rooms/${encodeURIComponent(route.roomId)}` : "#/rooms";
}
