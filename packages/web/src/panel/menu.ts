import type { LitElement, ReactiveController } from "lit";
import { deepActive } from "./modal.ts";
import { emit } from "./panel-events.ts";

/** What a disclosure menu's element tells its `Menu`. */
export type MenuOwner = Readonly<{
  isOpen(): boolean;
  /** What holds the open menu and its button: a tap inside it does not close. */
  container(): Element | undefined;
  /** The button that opened the menu; it takes the focus back. */
  button(): HTMLElement | undefined;
  close(): void;
}>;

/** Whether `node` is `container` or lies inside it, shadow trees included. */
function within(container: Element, node: Node): boolean {
  let current: Node | undefined = node;
  while (current !== undefined && current !== container) {
    current = current.parentNode ?? (current instanceof ShadowRoot ? current.host : undefined);
  }
  return current === container;
}

/**
 * A menu that is a plain disclosure: Escape or a tap outside closes it, and the focus goes back to
 * its button, unless another control already has it.
 */
export class Menu implements ReactiveController {
  private readonly host: LitElement;
  private readonly owner: MenuOwner;
  /** As in the last render. */
  private open = false;

  constructor(host: LitElement, owner: MenuOwner) {
    this.host = host;
    this.owner = owner;
    host.addController(this);
  }

  hostConnected(): void {
    this.host.addEventListener("keydown", this.onKey);
    this.host.ownerDocument.addEventListener("click", this.onTap, { capture: true });
  }

  hostDisconnected(): void {
    this.host.removeEventListener("keydown", this.onKey);
    this.host.ownerDocument.removeEventListener("click", this.onTap, { capture: true });
  }

  hostUpdated(): void {
    const open = this.owner.isOpen();
    if (open && !this.open) emit(this.host, "hm-overlay-opened", {});
    this.open = open;
  }

  close(): void {
    if (!this.owner.isOpen()) return;
    const container = this.owner.container();
    const button = this.owner.button();
    this.owner.close();
    const active = deepActive(this.host.ownerDocument);
    if (active === undefined || (container !== undefined && within(container, active))) {
      button?.focus();
    }
  }

  private readonly onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape") this.close();
  };

  private readonly onTap = (event: Event): void => {
    const container = this.owner.container();
    if (container === undefined || !event.composedPath().includes(container)) this.close();
  };
}
