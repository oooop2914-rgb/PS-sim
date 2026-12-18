// Dijalankan PERTAMA (diimpor paling awal di index.jsx), sebelum React dimuat.
// Production: matikan hook React DevTools supaya state komponen tidak mudah diinspeksi.
if (import.meta.env.PROD && typeof window !== 'undefined') {
  const noop = () => {};
  const stub = { isDisabled: true, supportsFiber: true, renderers: new Map(), inject: noop, onCommitFiberRoot: noop, onCommitFiberUnmount: noop, onPostCommitFiberRoot: noop, checkDCE: noop };
  try {
    const existing = window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    if (existing && typeof existing === 'object') {
      for (const k of Object.keys(existing)) existing[k] = typeof existing[k] === 'function' ? noop : null;
    } else {
      Object.defineProperty(window, '__REACT_DEVTOOLS_GLOBAL_HOOK__', { value: stub, writable: false, configurable: false });
    }
  } catch { /* abaikan */ }
}
