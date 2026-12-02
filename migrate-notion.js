// One-time, safe to re-run: adds TankName, Username and ArtMessageId to an existing Players database.
// Run: npm run migrate-notion
import 'dotenv/config';
import { Client } from '@notionhq/client';

const notion = new Client({ auth: process.env.NOTION_TOKEN, notionVersion: '2022-06-28' });
const id = process.env.NOTION_DB_PLAYERS;
if (!id) { console.error('NOTION_DB_PLAYERS is not set in .env'); process.exit(1); }

const db = await notion.databases.retrieve({ database_id: id });
const wanted = ['TankName', 'Username', 'ArtMessageId'];
const missing = wanted.filter((k) => !(k in db.properties));
if (!missing.length) { console.log('✅ Players database already has all new columns. Nothing to do.'); process.exit(0); }
await notion.databases.update({ database_id: id, properties: Object.fromEntries(missing.map((k) => [k, { rich_text: {} }])) });
console.log(`✅ Added columns: ${missing.join(', ')}`);
