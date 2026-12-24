/** Where the panel is: a tab, one room's or schedule's page, or the house settings (`settings`). */
export type Route =
  | Readonly<{ tab: "rooms" }>
  | Readonly<{ tab: "room"; roomId: string }>
  | Readonly<{ tab: "schedules" }>
  | Readonly<{ tab: "schedule"; scheduleId: string }>
  | Readonly<{ tab: "seasons" }>
  | Readonly<{ tab: "settings" }>;

const ROOMS: Route = { tab: "rooms" };

/**
 * `#/rooms/<id>` is a room and `#/schedules/<id>` a schedule (ids URI-encoded), `#/schedules` the
 * list of schedules, `#/seasons` Seasons and modes, `#/settings` House settings; anything else, the
 * empty hash included, is Rooms.
 */
export function parseRoute(hash: string): Route {
  if (hash === "#/schedules") return { tab: "schedules" };
  if (hash === "#/seasons") return { tab: "seasons" };
  if (hash === "#/settings") return { tab: "settings" };
  const match = /^#\/(rooms|schedules)\/([^/]+)$/.exec(hash);
  if (match?.[2] === undefined) return ROOMS;
  let id: string;
  try {
    id = decodeURIComponent(match[2]);
  } catch {
    return ROOMS;
  }
  return match[1] === "rooms" ? { tab: "room", roomId: id } : { tab: "schedule", scheduleId: id };
}

export function routeHash(route: Route): string {
  switch (route.tab) {
    case "rooms":
      return "#/rooms";
    case "room":
      return `#/rooms/${encodeURIComponent(route.roomId)}`;
    case "schedules":
      return "#/schedules";
    case "schedule":
      return `#/schedules/${encodeURIComponent(route.scheduleId)}`;
    case "seasons":
      return "#/seasons";
    case "settings":
      return "#/settings";
  }
}
