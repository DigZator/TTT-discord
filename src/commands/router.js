// Routes every interaction (slash commands, buttons, menus, modals, autocomplete) to its feature.
import { AttachmentBuilder, MessageFlags, Events } from 'discord.js';
import { rangeOf } from '../engine/index.js';
import { renderBoard } from '../render/board.js';

const EPH = MessageFlags.Ephemeral;

export function registerInteractions({ client, engine, server, host, store }) {
  const reply = (i, res) => i.reply({ content: res.msg, flags: EPH });
  const act = (i, label, fn) => server.perform(i, label, fn);
  // Defer first: the engine lock can be busy for more than Discord's 3-second acknowledgment limit.
  const run = async (i, label, fn) => { await i.deferReply({ flags: EPH }); const res = await act(i, label, fn); return i.editReply(res.msg); };

  client.on(Events.InteractionCreate, async (i) => {
    try {
      if (i.isAutocomplete()) {
        const f = i.options.getFocused(true);
        if (f.name !== 'target') return;
        const list = engine.targetsInRange(i.user.id, f.value);
        return await i.respond(list.length ? list.map((t) => ({ name: t.label.slice(0, 100), value: t.id }))
          : f.value ? [] : [{ name: 'No tanks in your range', value: '__none__' }]);
      }
      if (i.isButton() || i.isStringSelectMenu() || i.isUserSelectMenu() || i.isModalSubmit()) {
        if (/^(d|m):/.test(i.customId)) return await server.dash(i);
        if (/^hm?:/.test(i.customId)) return await host.handle(i);
        if (/^pm?:/.test(i.customId)) return await server.profileInteraction(i);
        return;
      }
      if (!i.isChatInputCommand()) return;
      const uid = i.user.id;
      switch (i.commandName) {
        case 'setup-server': {
          await i.deferReply({ flags: EPH });
          try { return await i.editReply(await server.setup(uid)); }
          catch (err) { server.error(err, 'setup'); return await i.editReply(`❌ Setup stopped: ${err.message}`.slice(0, 1900)); }
        }
        case 'join': {
          await i.deferReply({ flags: EPH });
          if (!server.ready) return await i.editReply('❌ The server has not been set up yet. Ask an admin to run /setup-server.');
          const res = await act(i, 'join', () => engine.join(uid, i.user.username)); // the Discord account name, never the server nickname
          if (!res.ok) return await i.editReply(res.msg);
          const room = await server.assignFreeRoom(uid);
          if (!room) { await engine.removePlayer(uid); return await i.editReply('❌ No free player room is available.'); }
          const n = engine.players.size;
          await server.post('announcements', `👋 A new tank joined the game (${n}/${engine.maxPlayers}).`); // anonymous: names are chosen in the room
          return await i.editReply(`${res.msg}\nYour private room: <#${room.channel}>. Set your tank name and display art there.`);
        }
        case 'tank-art': {
          await i.deferReply({ flags: EPH });
          if (!engine.players.has(uid)) return await i.editReply('You are not in this game.');
          try { await server.art.setFromAttachment(uid, i.options.getAttachment('image')); return await i.editReply('✅ Display art updated.'); }
          catch (err) { return await i.editReply(`❌ ${err.message}`); }
        }
        case 'status': return run(i, 'status', () => engine.status(uid));
        case 'move': return run(i, `move ${i.options.getString('direction')} ${i.options.getInteger('amount') ?? 1}`,
          () => engine.move(uid, i.options.getString('direction'), i.options.getInteger('amount') ?? 1));
        case 'attack': return run(i, 'attack', () => engine.attack(uid, i.options.getString('target')));
        case 'upgrade-range': return run(i, `invest-range ${i.options.getInteger('ap')}`, () => engine.upgrade(uid, i.options.getInteger('ap')));
        case 'heal': return run(i, 'heal', () => engine.heal(uid));
        case 'transfer': return run(i, `transfer ${i.options.getInteger('ap')}`,
          () => engine.transfer(uid, i.options.getString('target'), i.options.getInteger('ap')));
        case 'pass': return run(i, 'pass', () => engine.pass(uid));
        case 'vote': return run(i, 'vote', () => engine.vote(uid, i.options.getUser('target').id));
        case 'declare-world-peace': return run(i, 'declare-world-peace', () => engine.declarePeace(uid));
        case 'board': {
          const me = engine.players.get(uid);
          server.view(i, 'board');
          return i.reply({
            content: me?.alive ? `Your range (${rangeOf(me)}) is shaded blue.` : 'Current battlefield.',
            files: [new AttachmentBuilder(renderBoard(engine.living(), { me: me?.alive ? me : null, art: server.art.imgs() }), { name: 'board.png' })],
            flags: EPH,
          });
        }
        case 'victory-board': {
          await i.deferReply({ flags: EPH });
          const ch = server.infra?.channels?.victory;
          return await i.editReply({ content: ch ? `Also kept up to date in <#${ch}>.` : '', embeds: [await server.victoryEmbed()] });
        }
      }
    } catch (e) {
      server.error(e, `interaction ${i.commandName ?? i.customId ?? ''}`);
      const msg = '⚠️ Something went wrong processing that. It has been logged.';
      if (i.deferred || i.replied) i.editReply(msg).catch(() => {});
      else if (!i.isAutocomplete()) i.reply({ content: msg, flags: EPH }).catch(() => {});
    }
  });
}