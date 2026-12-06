// Runs the vault code (WebAssembly) off the main thread, so the page stays responsive while keys are derived.
import init, * as vx from "./pkg/vantyx_wasm.js";
const ready = init();
self.onmessage = async (e) => {
  const { id, fn, args } = e.data;
  try {
    await ready;
    self.postMessage({ id, ok: true, value: vx[fn](...args) });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message ? err.message : err) });
  }
};
self.postMessage({ id: 0, ok: true, value: "loading" });
ready.then(() => self.postMessage({ id: -1, ok: true, value: "ready" }), (err) => self.postMessage({ id: -1, ok: false, error: String(err) }));
