/**
 * Helpers for the panel's element tests: queries that go through shadow roots, and a wait for
 * every Lit element in a tree to finish rendering.
 */

import { vi } from "vitest";

type Updating = Element & Readonly<{ updateComplete: Promise<boolean>; isUpdatePending: boolean }>;

function isUpdating(element: Element): element is Updating {
  return "updateComplete" in element && "isUpdatePending" in element;
}

/** Every element under `root`, its shadow trees included, in document order. */
function* walk(root: Element | ShadowRoot | Document): Generator<Element> {
  for (const element of root.querySelectorAll("*")) {
    yield element;
    if (element.shadowRoot !== null) yield* walk(element.shadowRoot);
  }
}

function scope(host: Element): Element | ShadowRoot {
  return host.shadowRoot ?? host;
}

/**
 * The first match of `path`: each selector is looked up in the shadow root of the previous match
 * (in the element itself when it has none). Undefined when a step finds nothing.
 */
export function maybe(host: Element, ...path: readonly string[]): HTMLElement | undefined {
  let current: Element = host;
  for (const selector of path) {
    const next = scope(current).querySelector(selector);
    if (next === null) return undefined;
    current = next;
  }
  return current as HTMLElement;
}

/** As `maybe`, but a missing step throws, naming the path. */
export function find(host: Element, ...path: readonly string[]): HTMLElement {
  const found = maybe(host, ...path);
  if (found === undefined) throw new Error(`nothing at ${path.join(" › ")}`);
  return found;
}

/** Every match of the last selector, inside the first match of the ones before it. */
export function findAll(host: Element, ...path: readonly string[]): readonly HTMLElement[] {
  const last = path.at(-1);
  if (last === undefined) return [];
  const parent = path.length === 1 ? host : maybe(host, ...path.slice(0, -1));
  if (parent === undefined) return [];
  return [...scope(parent).querySelectorAll<HTMLElement>(last)];
}

/** The text of a node, read through shadow roots, with white space collapsed. */
export function deepText(node: Node): string {
  const parts: string[] = [];
  const visit = (current: Node): void => {
    if (current.nodeType === Node.TEXT_NODE) {
      parts.push(current.textContent ?? "");
      return;
    }
    if (current instanceof Element && current.shadowRoot !== null) visit(current.shadowRoot);
    for (const child of current.childNodes) visit(child);
  };
  visit(node);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

const nextFrame = () => new Promise(requestAnimationFrame);

/** What `act` scrolls into view until the next frame is drawn: each element, and how. */
export async function scrolledBy(act: () => Promise<void>): Promise<readonly unknown[]> {
  // Not what an earlier test left to its next frame.
  await nextFrame();
  const spy = vi.spyOn(Element.prototype, "scrollIntoView");
  try {
    await act();
    await nextFrame();
    return spy.mock.contexts.map((element, i) => [element, ...(spy.mock.calls[i] ?? [])]);
  } finally {
    spy.mockRestore();
  }
}

/** Leaves the field, as a person who goes on to another control does. */
export function leaveField(field: HTMLElement): void {
  field.focus();
  field.blur();
}

/** Lets pending promise callbacks run (fake API answers resolve in microtasks). */
async function microtasks(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

/**
 * Waits until `host` and every Lit element in its trees have rendered, and no update is pending.
 * An element that renders new children is waited for in the next round.
 */
export async function settled(host: Element): Promise<void> {
  for (let round = 0; round < 20; round += 1) {
    await microtasks();
    const elements = [host, ...walk(scope(host))].filter(isUpdating);
    await Promise.all(elements.map((element) => element.updateComplete));
    await microtasks();
    if (![host, ...walk(scope(host))].filter(isUpdating).some((e) => e.isUpdatePending)) return;
  }
  throw new Error("the elements did not settle");
}
