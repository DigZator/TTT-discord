// Result helpers and the mutex that serialises every state change.
export const ok = (msg) => ({ ok: true, msg });
export const fail = (msg) => ({ ok: false, msg: `❌ ${msg}` });
export const idx = (list, rank) => (rank >= 1 && rank <= list.length ? list[rank - 1] : 0);

export class Mutex {
  constructor() { this.p = Promise.resolve(); }
  run(fn) { const r = this.p.then(fn); this.p = r.catch(() => {}); return r; }
}

/** Copies the methods (and getters) of mixin classes onto a target class prototype. */
export function mixin(Target, ...mixins) {
  for (const M of mixins)
    for (const key of Object.getOwnPropertyNames(M.prototype)) {
      if (key === 'constructor') continue;
      Object.defineProperty(Target.prototype, key, Object.getOwnPropertyDescriptor(M.prototype, key));
    }
  return Target;
}
