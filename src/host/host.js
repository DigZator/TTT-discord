// Host control panel (#main-control).
// Destructive actions need a reason + CONFIRM and are logged to #masterlogger.

import { mixin } from '../engine/util.js';
import { PanelMethods } from './panel.js';
import { ArchiveMethods } from './archive.js';
import { HandlerMethods } from './handler.js';
import { ReplayMethods } from './replay.js';
import { ReplayExportMethods } from './replayExport.js';

export class Host {
  constructor(server) { this.s = server; this.ui = new Map(); this.dirty = true; }

  get e() { return this.s.engine; }

  start() { this.loadArchiveJob().catch((e) => this.s.error(e, 'archive-resume')); setInterval(() => this.refresh().catch((e) => this.s.error(e, 'host-panel')), 15000); }

  clock() {
    const e = this.e;
    return `${e.now().toFormat('ccc d LLL, HH:mm:ss ZZZZ')} (${e.tz}) · window ${e.windowText()}`;
  }

  async refresh(force = false) {
    const ch = await this.s.chan('control'); if (!ch) return;
    const inf = this.s.infra, payload = this.payload();
    const msg = inf.controlMsg && !force ? await ch.messages.fetch(inf.controlMsg).catch(() => null) : null;
    if (msg) await msg.edit(payload);
    else {
      if (inf.controlMsg) await ch.messages.delete(inf.controlMsg).catch(() => {});
      inf.controlMsg = (await ch.send(payload)).id; this.s.saveInfra();
    }
  }
}

mixin(Host, PanelMethods, ArchiveMethods, HandlerMethods, ReplayMethods, ReplayExportMethods);
