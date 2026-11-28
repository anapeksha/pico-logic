import { beforeEach, vi } from "vitest";

// jsdom has no media-query engine. Registry sidebar tests use its desktop fallback;
// viewport/layout behavior is exercised separately in the Playwright projects.
beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string): MediaQueryList => ({
    media,
    matches: false,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  }));
});
