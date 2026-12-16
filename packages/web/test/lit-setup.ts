// Tests run Lit's development build, which warns about misuse (a change during an update, say).
// Its one notice that it is in dev mode is expected there, so it is marked as already shown.
declare global {
  var litIssuedWarnings: Set<string> | undefined;
}

(globalThis.litIssuedWarnings ??= new Set()).add("dev-mode");

export {};
