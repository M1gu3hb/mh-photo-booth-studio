import { createWebApi } from './api/createWebApi';

/**
 * Installs the browser implementation of the preload bridge. main.tsx imports
 * this module before '@renderer/main', so ES module evaluation order guarantees
 * window.photoBooth exists before the renderer's App renders. It is locked
 * (non-writable, non-configurable) exactly like the contextBridge object.
 */
Object.defineProperty(window, 'photoBooth', {
  value: createWebApi(),
  writable: false,
  configurable: false,
  enumerable: true
});
