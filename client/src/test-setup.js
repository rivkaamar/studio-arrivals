import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(cleanup);

// jsdom has no layout, so no ResizeObserver; the sheet only uses it to size its empty rows.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// Nor scrolling: the sheet scrolls the active cell into view.
Element.prototype.scrollIntoView ??= function scrollIntoView() {};
