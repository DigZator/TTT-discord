// Human-readable text for events: the host's full audit line, and each tank's private history line(s).
// Private rule: a tank never learns another tank's hearts, AP, range, jury votes or totals. Who attacked whom stays
// private unless the attack eliminated someone (eliminations are public in the killfeed).
import { tile } from './constants.js';

const cap = (s) => String(s ?? '');

/** Full detail, for the host. nm(id) -> tank name. */
export function hostText(ev, nm) {
  const n = (id) => `**${nm(id)}**`;
  switch (ev.type) {
    case 'game.start': return `Game started: ${ev.players} players, ${ev.grid}×${ev.grid} grid (min ${ev.minPlayers}${ev.expectedPlayers ? `, expected ${ev.expectedPlayers}` : ''}).`;
    case 'game.map': return `Map released on a ${ev.grid}×${ev.grid} grid; tanks placed.`;
    case 'game.activate': return 'First operation window opened; dashboards live; no AP granted.';
    case 'game.end': return ev.kind === 'host' ? 'Game ended by the host.' : `Game ended (${ev.kind}).` + (ev.scores?.length ? ' Points: ' + ev.scores.filter((s) => s.victory + s.placement > 0).map((s) => `${nm(s.uid)} ${s.victory + s.placement}`).join(', ') : '');
    case 'game.reset': return 'Game reset; new event log started.';
    case 'game.pause': return 'Game paused.';
    case 'game.resume': return ev.mode === 'skip' ? `Game resumed after ${ev.minutes} min, original clock kept (performed now: ${ev.performed?.join(', ') || 'nothing'}; closed at once: ${ev.closed?.join(', ') || 'nothing'}; skipped: ${ev.skipped?.join(', ') || 'nothing'}).`
      : ev.mode === 'shift' ? (ev.shiftMs ? `Game resumed after ${ev.minutes} min; the rest of the current cycle moved ${Math.round(ev.shiftMs / 60000)} min later (this cycle only).` : `Game resumed after ${ev.minutes} min; nothing was missed, so nothing moved.`)
      : `Game resumed after ${ev.minutes} min (caught up: ${ev.caught?.join(', ') || 'nothing'}; skipped: ${ev.skipped?.join(', ') || 'nothing'}).`; // older log
    case 'schedule.change': return `Schedule changed: ${JSON.stringify(ev.schedule)}.`;
    case 'settings.change': return `Settings changed: ${JSON.stringify(ev.settings)}.`;
    case 'player.join': return `${n(ev.uid)} joined (@${ev.username ?? '?'}).`;
    case 'player.replace': return `${n(ev.to)} replaced ${nm(ev.from)}'s account (@${ev.username ?? '?'}).`;
    case 'player.remove': return `${n(ev.uid)} was removed before the game started.`;
    case 'name.change': return `${cap(ev.old)} renamed to ${n(ev.uid)}${ev.host ? ' (by host)' : ''}.`;
    case 'move.step': return `${n(ev.uid)} moved one tile ${ev.dir} (step ${ev.step} of ${ev.of}).`;
    case 'jury.round': return `Jury round ${ev.round}: ${ev.jurors.length} juror${ev.jurors.length === 1 ? '' : 's'}, ${Object.values(ev.votes).filter(Boolean).length} voted${Object.keys(ev.void ?? {}).length ? `, ${Object.keys(ev.void).length} vote(s) for tanks no longer alive did not count` : ''}.`;
    case 'role.change': return `Role for ${n(ev.uid)}: ${ev.to}${ev.reason ? ` (${ev.reason})` : ''}.`;
    case 'art.upload': return `${n(ev.uid)} set display art.`;
    case 'art.remove': return `${n(ev.uid)} removed display art.`;
    case 'sched.run': if (ev.name === 'shift_end') return 'The pause shift ended with the shifted window; the schedule is back to normal.'; return `Scheduled ${ev.name}${ev.manual ? ' (manual)' : ''}: ${ev.ok ? (ev.reason === 'pause' ? 'skipped (fell inside a pause)' : ev.reason === 'shift' ? 'dropped (swallowed by a long shift)' : ev.reason === 'resume' ? 'performed at resume' : ev.skipped ? 'no effect' : 'ok') : `FAILED — ${ev.error}`}.`;
    case 'bot.error': return `Bot error in ${ev.where}: ${ev.message}`;
    case 'bot.recover': return `Recovery after an unclean stop: ${ev.fixed.length} value(s) corrected from the event log.`;
    case 'archive.step': return `Archive ${ev.step}${ev.source ? ` (${ev.source})` : ''}: ${ev.ok ? 'ok' : 'FAILED'}${ev.detail ? ` — ${ev.detail}` : ''}.`;
    case 'action.move': return `${n(ev.uid)} moved ${ev.amount} ${ev.dir}.`;
    case 'action.attack': return `${n(ev.uid)} attacked ${n(ev.target)}${ev.eliminated ? ' (eliminated)' : ''}.`;
    case 'action.upgrade': return `${n(ev.uid)} invested ${ev.amount} AP in range.`;
    case 'action.heal': return `${n(ev.uid)} healed.`;
    case 'action.transfer': return `${n(ev.uid)} sent ${ev.amount} AP to ${n(ev.target)}.`;
    case 'action.pass': return `${n(ev.uid)} passed.`;
    case 'action.fail': return `${n(ev.uid)} failed \`${ev.action}\`: ${ev.reason}`;
    case 'vote.cast': return `${n(ev.uid)} voted for ${n(ev.target)}.`;
    case 'jury.remind': return `Jury reminder sent (${ev.count} juror${ev.count === 1 ? '' : 's'} had not voted).`;
    case 'jury.tally': if (ev.skipped) return 'Jury tally skipped after a pause: voting stopped, the round\'s votes were discarded.'; return 'Jury tally: ' + (Object.entries(ev.counts ?? {}).map(([t, c]) => `${nm(t)} ${c} vote${c === 1 ? '' : 's'}${ev.bonus?.[t] ? ` (+${ev.bonus[t]} AP)` : ''}`).join(', ') || 'no votes') + '.';
    case 'ap.daily': return 'AP granted: ' + Object.entries(ev.grants ?? {}).map(([u, [b, j]]) => `${nm(u)} +${b}${j ? `+${j} jury` : ''}`).join(', ') + '.';
    case 'penalty': return ev.skipped ? 'Inactivity penalty skipped (bot offline).' : `Inactivity penalty: ${ev.lazy?.length ? ev.lazy.map(nm).join(', ') + ' lost a heart' : 'nobody penalised'}${ev.dead?.length ? `; eliminated: ${ev.dead.map(nm).join(', ')}` : ''}.`;
    case 'eliminate': return `${n(ev.uid)} eliminated (${ev.cause}${ev.by ? ` by ${nm(ev.by)}` : ''}), placement #${ev.placement}.`;
    case 'peace.declare': return `${n(ev.uid)} declared World Peace.`;
    case 'peace.reject': return `World Peace rejected by ${n(ev.by)}'s attack.`;
    case 'admin.set': return `Host set ${n(ev.uid)}.${ev.field}: ${ev.before} → ${ev.after}.`;
    case 'admin.revive': return `Host revived ${n(ev.uid)} (${ev.hearts} heart, ${ev.ap} AP).`;
    case 'admin.flag': // legacy: the Host Flag tool was removed (OD-14); old logs still read
       return `Host ${ev.reason ? 'flagged' : 'cleared the flag on'} ${n(ev.uid)}${ev.reason ? `: ${ev.reason}` : ''}.`;
    case 'sys.delta': return `Unattributed state change (${ev.reason || 'system'}).`;
    default: return `${ev.type} ${JSON.stringify(Object.fromEntries(Object.entries(ev).filter(([k]) => !['v', 'seq', 'ts', 'type', 'day', 'round', 'changes', 'state', 'key'].includes(k))))}`;
  }
}

/**
 * Private history lines for tank `uid` caused by this event (array, usually 0 or 1 lines).
 * ctx: { name(id), player(id) } - player() reads the tank's current values (called while the event is being recorded).
 */
export function playerLines(ev, uid, ctx) {
  const me = ctx.player(uid), nm = ctx.name;
  const out = [];
  switch (ev.type) {
    case 'game.map': if (me && me.x != null) out.push(`📍 The map is open. Your tank is at **${tile(me.x, me.y)}** (${me.hearts}❤ · ${me.ap} AP · range 2).`); break;
    case 'action.move': if (ev.uid === uid) out.push(`🚜 Moved ${ev.amount} ${ev.dir} to **${tile(me.x, me.y)}**. AP left: ${me.ap}`); break;
    case 'action.attack':
      if (ev.uid === uid) out.push(ev.eliminated ? `💥 You attacked **${nm(ev.target)}** and eliminated them. AP left: ${me.ap}` : `💥 You attacked **${nm(ev.target)}**. AP left: ${me.ap}`);
      else if (ev.target === uid && !ev.eliminated) out.push(`💥 You were hit and lost a heart. Hearts: ${me.hearts}`); // attacker stays private unless there is an elimination
      break;
    case 'action.upgrade': if (ev.uid === uid) out.push(`🔭 Invested ${ev.amount} AP in range (invested ${me.invested}). AP left: ${me.ap}`); break;
    case 'action.heal': if (ev.uid === uid) out.push(`❤️ Healed. Hearts: ${me.hearts}. AP left: ${me.ap}`); break;
    case 'action.transfer':
      if (ev.uid === uid) out.push(`📦 Sent ${ev.amount} AP to **${nm(ev.target)}**. AP left: ${me.ap}`);
      else if (ev.target === uid) out.push(`📦 **${nm(ev.uid)}** sent you ${ev.amount} AP. AP: ${me.ap}`);
      break;
    case 'action.pass': if (ev.uid === uid) out.push('✅ Passed: registered as active.'); break;
    case 'action.fail': if (ev.uid === uid) out.push(`❌ \`${ev.action}\` failed: ${ev.reason}`); break;
    case 'vote.cast': if (ev.uid === uid) out.push(`⚖️ Your jury vote went to **${nm(ev.target)}**.`); break;
    case 'ap.daily': if (ev.grants?.[uid]) { const [b, j] = ev.grants[uid]; out.push(`⚡ +${b} AP${j ? ` and +${j} jury bonus AP` : ''}. AP: ${me.ap}`); } break;
    case 'penalty': if (ev.lazy?.includes(uid) && !ev.dead?.includes(uid)) out.push(`⏰ Inactivity penalty: you lost a heart. Hearts left: ${me.hearts}`); break;
    case 'eliminate':
      if (ev.uid === uid) out.push(ev.cause === 'attack' ? `💀 You were eliminated by **${nm(ev.by)}** (placement #${ev.placement}). You now have access to the jury.`
        : ev.cause === 'penalty' ? `💀 You were eliminated by the inactivity penalty (placement #${ev.placement}). You now have access to the jury.`
        : `💀 You were eliminated by the host (placement #${ev.placement}). You now have access to the jury.`);
      break;
    case 'admin.set': if (ev.uid === uid) out.push(`🛠️ The host adjusted your ${ev.field}: ${ev.before} → ${ev.after}.`); break;
    case 'admin.revive': if (ev.uid === uid) out.push('✨ The host revived your tank.'); break;
    case 'game.end': { const s = ev.scores?.find((r) => r.uid === uid); if (s) out.push(`🏁 The game is over. You scored **${s.victory + s.placement}** point${s.victory + s.placement === 1 ? '' : 's'}.`); break; }
    default: break;
  }
  return out;
}

/** Which tanks should be told about this event (candidates for playerLines). */
export function affected(ev) {
  const ids = new Set();
  for (const k of ['uid', 'target', 'by']) if (ev[k]) ids.add(ev[k]);
  for (const k of ['grants', 'bonus']) for (const id of Object.keys(ev[k] ?? {})) ids.add(id);
  for (const id of ev.lazy ?? []) ids.add(id);
  for (const s of ev.scores ?? []) ids.add(s.uid);
  if (ev.type === 'game.map') for (const c of ev.changes ?? []) ids.add(c.uid);
  if (ev.type === 'action.attack') ids.delete('');
  return [...ids];
}
