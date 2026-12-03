// Entry point: wires the engine, the Discord layer, the host panel and the interaction router together.
import 'dotenv/config';
import { Client, GatewayIntentBits, PermissionsBitField, Events } from 'discord.js';
import { Store } from './store/store.js';
import { Engine } from './engine/index.js';
import { Server } from './discord/server.js';
import { Host } from './host/host.js';
import { commands } from './commands/definitions.js';
import { registerInteractions } from './commands/router.js';
import { ROOMS } from './discord/util.js';
import { DateTime } from 'luxon';

const env = process.env;
if (!DateTime.now().setZone(env.TZ || 'Asia/Kolkata').isValid) { console.error(`Invalid TZ "${env.TZ}" in .env (use an IANA name such as Asia/Kolkata).`); process.exit(1); }
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildMembers] }); // GuildMembers = privileged: enable it in the Developer Portal
const store = new Store();
const engine = new Engine(store, {
  tz: env.TZ || 'Asia/Kolkata',
  announce: (text, opts) => server.announce(text, opts),
  minPlayers: Number(env.MIN_PLAYERS || 6), maxPlayers: Math.min(ROOMS, Number(env.MAX_PLAYERS || 15)), // there are only ROOMS player rooms
});
const server = new Server(client, engine, store, env);
const host = new Host(server);
store.onScoresSaved = () => server.updateVictoryBoard(); // repaint once the Notion score writes have landed
server.host = host;
engine.hooks = {
  touch: (uid) => server.touch(uid),
  touchAll: () => server.touchAll(),
  jury: () => server.markJury(),
  renamed: (uid) => server.onRenamed(uid),
  mapRelease: () => server.releaseMap(),
  scheduleChanged: () => server.syncContent(['gamerules', 'faq', 'jury']).catch((e) => server.error(e, 'content sync')), // times in the rules text follow the schedule
  log: (text) => server.logTag('EVENT', text),
  event: (ev) => server.onEvent(ev), // private player history + backups
};

process.on('unhandledRejection', (e) => server.error(e, 'unhandledRejection'));
process.on('uncaughtException', (e) => server.error(e, 'uncaughtException'));

if (engine.recovered?.length) server.logTag('RECOVERY', `The event log was ahead of Notion after the last stop; ${engine.recovered.length} value(s) corrected: ${engine.recovered.slice(0, 8).join('; ')}`);

registerInteractions({ client, engine, server, host, store });

client.on(Events.GuildMemberAdd, (m) => { if (m.guild.id === env.GUILD_ID) server.onMemberAdd(m); });

// Keep the dashboard as the newest message in its thread if a player chats there.
client.on(Events.MessageCreate, (m) => {
  if (m.author.bot || !m.channel.isThread()) return;
  const room = server.roomOfThread(m.channelId);
  if (room?.uid) server.touch(room.uid, true);
});

client.once(Events.ClientReady, async () => {
  await server.init();
  host.start();
  if (server.ready) await server.setup(null, { boot: true }).catch((e) => server.error(e, 'boot repair')); // re-creates anything deleted while offline
  if (server.ready) { server.reconcileRoomNames(); server.art.loadAll().catch((e) => server.error(e, 'art load')); for (const r of server.infra.rooms) if (r?.uid) server.queueProfile(r.n); }
  if (server.ready && server.released && !server.infra.allianceOpen) server.releaseMap(); // a release interrupted by a restart is completed
  await client.application.commands.set(commands, env.GUILD_ID);
  setInterval(() => engine.tick().catch((e) => server.error(e, 'tick')), 5000);
  const perms = new PermissionsBitField(['Administrator']).bitfield; // the bot can only grant the Host role Administrator if it holds it itself
  console.log(`Ready as ${client.user.tag}. Server structure ${server.ready ? 'found' : 'NOT set up yet — run /setup-server'}.`);
  console.log(`Invite URL: https://discord.com/oauth2/authorize?client_id=${env.CLIENT_ID}&scope=bot%20applications.commands&permissions=${perms}`);
});

await engine.init();
await client.login(env.DISCORD_TOKEN);
