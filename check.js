import 'dotenv/config';
import { Client } from '@notionhq/client';

const env = process.env;
const pass = (m) => console.log(`✅ ${m}`);
const bad = (m) => console.log(`❌ ${m}`);

const discord = async (path) => {
  const r = await fetch(`https://discord.com/api/v10${path}`, { headers: { Authorization: `Bot ${env.DISCORD_TOKEN}` } });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

// ---------- presence ----------
console.log('--- .env values present? ---');
for (const k of ['DISCORD_TOKEN', 'CLIENT_ID', 'GUILD_ID', 'TZ', 'NOTION_TOKEN',
  'NOTION_DB_PLAYERS', 'NOTION_DB_VOTES', 'NOTION_DB_GAME', 'NOTION_DB_SCORES', 'NOTION_DB_LOG']) {
  const v = env[k];
  if (!v) bad(`${k} is missing/empty`);
  else if (v !== v.trim() || /^["']|["']$/.test(v)) bad(`${k} has stray spaces or quotes`);
  else pass(`${k} set (${v.length} chars)`);
}

// ---------- discord ----------
console.log('\n--- Discord ---');
const parts = (env.DISCORD_TOKEN ?? '').split('.');
if (parts.length !== 3) bad(`DISCORD_TOKEN has ${parts.length} dot-separated parts; a bot token has 3. You probably pasted the wrong secret (Client Secret / Public Key / Application ID).`);
const me = await discord('/users/@me');
if (me.status === 200) pass(`DISCORD_TOKEN valid (bot: ${me.body.username})`);
else bad(`DISCORD_TOKEN rejected by Discord (HTTP ${me.status}). Developer Portal -> Bot -> Reset Token -> paste the new one.`);

if (me.status === 200) {
  const app = await discord('/oauth2/applications/@me');
  if (app.body.id === env.CLIENT_ID) pass('CLIENT_ID matches this bot');
  else bad(`CLIENT_ID is wrong. This token belongs to application ID ${app.body.id}`);

  const g = await discord(`/guilds/${env.GUILD_ID}`);
  if (g.status === 200) pass(`GUILD_ID ok (server: ${g.body.name})`);
  else bad(`GUILD_ID failed (HTTP ${g.status}): wrong ID, or the bot was never invited to that server`);
}

// ---------- notion ----------
console.log('\n--- Notion ---');
if (!env.NOTION_DB_EVENTS) console.log('⚠️  NOTION_DB_EVENTS is not set: the event log will live only in the local file (run npm run migrate-notion to create the Events database).');
const notion = new Client({ auth: env.NOTION_TOKEN, notionVersion: '2022-06-28' });
for (const k of ['PLAYERS', 'VOTES', 'GAME', 'SCORES', 'LOG', ...(env.NOTION_DB_EVENTS ? ['EVENTS'] : [])]) {
  try {
    const db = await notion.databases.retrieve({ database_id: env[`NOTION_DB_${k}`] });
    pass(`NOTION_DB_${k} ok ("${db.title?.[0]?.plain_text ?? ''}")`);
  } catch (e) {
    bad(`NOTION_DB_${k} failed: ${e.code ?? e.message}` +
      (e.code === 'unauthorized' ? ' -> NOTION_TOKEN is wrong' :
       e.code === 'object_not_found' ? ' -> wrong ID, or database not shared with your integration' : ''));
  }
}
