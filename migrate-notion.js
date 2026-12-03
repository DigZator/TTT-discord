import 'dotenv/config';
import { Client } from '@notionhq/client';

const notion = new Client({ auth: process.env.NOTION_TOKEN, notionVersion: '2022-06-28' });
const id = process.env.NOTION_DB_PLAYERS;

if (!id) { console.error('NOTION_DB_PLAYERS is not set in .env'); process.exit(1); }

const db = await notion.databases.retrieve({ database_id: id });
const wanted = ['TankName', 'Username', 'ArtMessageId'];
const missing = wanted.filter((k) => !(k in db.properties));

if (missing.length) {
  await notion.databases.update({ database_id: id, properties: Object.fromEntries(missing.map((k) => [k, { rich_text: {} }])) });
  console.log(`✅ Added columns: ${missing.join(', ')}`);
} else console.log('✅ Players database already has all columns.');

// The Events database (structured event log mirror used for recovery and replay)
if (process.env.NOTION_DB_EVENTS) console.log('✅ NOTION_DB_EVENTS is already set.');
else if (!process.env.NOTION_PARENT_PAGE_ID) console.log('ℹ️  To create the Events database, set NOTION_PARENT_PAGE_ID in .env and run this again.');
else {
  const db2 = await notion.databases.create({
    parent: { type: 'page_id', page_id: process.env.NOTION_PARENT_PAGE_ID }, title: [{ text: { content: 'TTT Events' } }],
    properties: { Seq: { title: {} }, Type: { rich_text: {} }, Day: { number: {} }, Data: { rich_text: {} } },
  });
  console.log(`✅ Created the Events database. Add this line to .env:\nNOTION_DB_EVENTS=${db2.id}`);
}