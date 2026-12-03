// #masterlogger: queued log lines, host-action logs, error logs and the action wrapper.
import { NOPING } from './util.js';

export class LoggingMethods {
  // ---------- masterlogger ----------
  log(line) { this.logQ.push(line); }

  logTag(tag, text) { this.log(`<t:${Math.floor(Date.now() / 1000)}:T> **[${tag}]** ${text}`); }

  error(e, ctx = '') { console.error(ctx, e); this.engine?.record('bot.error', { where: String(ctx || 'unknown').slice(0, 80), message: String(e?.message ?? e).slice(0, 300) }); this.logTag('ERROR', `${ctx} ${String(e?.stack ?? e).slice(0, 600)}`); }

  async flushLog() {
    if (!this.logQ.length) return;
    const ch = await this.chan('logger'); if (!ch) { this.logQ.length = 0; return; }
    let buf = '';
    while (this.logQ.length) {
      const l = this.logQ[0].slice(0, 1900);
      if (buf && (buf + '\n' + l).length > 1900) break;
      buf += (buf ? '\n' : '') + l; this.logQ.shift();
    }
    if (buf) await ch.send({ content: buf, allowedMentions: NOPING });
  }

  logHost(i, action, reason = '—', before = '', after = '') {
    const detail = before !== '' || after !== '' ? ` | ${before} → ${after}` : '';
    this.logTag('HOST', `**${this.displayName(i)}** (${i.user.id}) ${action} | reason: ${reason}${detail}`);
    this.store.log(`host:${action}`, `${i.user.id} | ${reason}${detail}`);
  }

  async perform(i, label, fn) {
    const res = await fn(), who = this.displayName(i);
    const tag = !res.ok ? 'FAIL' : label.startsWith('vote') ? 'JURY' : 'ACTION';
    this.logTag(tag, `**${who}** \`${label}\` — ${res.msg.replace(/^❌ /, '').replace(/\n/g, ' | ')}`);
    this.actions.push(`${res.ok ? '✅' : '❌'} ${who}: ${label}${res.ok ? '' : ' — ' + res.msg.replace(/^❌ /, '').slice(0, 60)}`);
    this.actions = this.actions.slice(-15);
    if (res.ok) this.boardDirty = true; // the board updates after every successful action (the signature check skips no-op repaints)
    return res;
  }

  view(i, label) { this.logTag('VIEW', `**${this.displayName(i)}** \`${label}\``); }
}
