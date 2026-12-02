// One-time: creates the 5 Notion databases under a parent page and prints the env lines.
// 1) Create a Notion integration -> NOTION_TOKEN  2) Make an empty page, share it with the integration
// 3) Put its ID in NOTION_PARENT_PAGE_ID  4) npm run setup-notion
import 'dotenv/config';
import { Client } from '@notionhq/client';

const notion = new Client({ auth: process.env.NOTION_TOKEN, notionVersion: '2022-06-28' });
const T = { title: {} }, R = { rich_text: {} }, N = { number: {} }, C = { checkbox: {} };
const schemas = {
  NOTION_DB_PLAYERS: ['TTT Players', { Name: T, DiscordId: R, X: N, Y: N, Hearts: N, AP: N, Invested: N, Alive: C, Active: C, Placement: N, Seq: N, TankName: R, Username: R, ArtMessageId: R }],
  NOTION_DB_VOTES: ['TTT Votes', { Voter: T, Round: N, Target: R }],
  NOTION_DB_GAME: ['TTT Game State', { Key: T, Value: R }],
  NOTION_DB_SCORES: ['TTT Victory Board', { Player: T, DiscordId: R, Victory: N, Placement: N, Total: N, Games: N }],
  NOTION_DB_LOG: ['TTT Log', { Event: T, Detail: R }],
};
for (const [env, [title, properties]] of Object.entries(schemas)) {
  const db = await notion.databases.create({
    parent: { type: 'page_id', page_id: process.env.NOTION_PARENT_PAGE_ID },
    title: [{ type: 'text', text: { content: title } }],
    properties,
  });
  console.log(`${env}=${db.id}`);
}
console.log('\nCopy the lines above into your .env');
