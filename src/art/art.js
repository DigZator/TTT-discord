import { createCanvas, loadImage } from '@napi-rs/canvas';
import { AttachmentBuilder } from 'discord.js';

// Image Size and Format
const SIZE = 128, MAX_BYTES = 5 * 1024 * 1024, TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const NOPING = { parse: [] };

export class Art {
  constructor(server) { this.s = server; this.cache = new Map(); } // uid -> { img, url, msgId }

  // Centre-crops to a square and scales to 128x128 PNG. Throws a user-readable Error for bad input.
  async process(buf) {
    let img;
    try { img = await loadImage(buf); } catch { throw new Error('That file is not a readable image (use PNG, JPEG or WebP).'); }
    // Minimum image size - 32x32
    if (img.width < 32 || img.height < 32) throw new Error('That image is too small (at least 32×32 pixels).');

    const side = Math.min(img.width, img.height), sx = (img.width - side) / 2, sy = (img.height - side) / 2;
    const c = createCanvas(SIZE, SIZE), ctx = c.getContext('2d');

    ctx.drawImage(img, sx, sy, side, side, 0, 0, SIZE, SIZE);
    return c.toBuffer('image/png');
  }

  async setFromAttachment(uid, att) {
    // Validate MIME type (strip parameters before checking)
    if (!TYPES.includes((att.contentType ?? '').split(';')[0])) {
      throw new Error('Art must be a PNG, JPEG or WebP image.');
    }

    // Enforce maximum upload size
    if (att.size > MAX_BYTES) {
      throw new Error('That image is larger than 5 MB.');
    }

    // Download the attachment bytes from its URL
    const res = await fetch(att.url);
    if (!res.ok) {
      throw new Error('Could not download that image. Try uploading it again.');
    }

    // Convert response body to a Node Buffer for image processing
    const png = await this.process(Buffer.from(await res.arrayBuffer()));

    // Confirm the user (`uid`) is an active player
    const p = this.s.engine.players.get(uid);
    if (!p) {
      throw new Error('You are not in this game.');
    }

    // Retrieve the designated log store channel
    const ch = await this.s.chan('logger');
    if (!ch) {
      throw new Error('The log channel is missing; ask the host to run /setup-server.');
    }

    // Post the processed PNG to the log channel without pinging anyone
    const msg = await ch.send({
      content: `🖼️ Display art for **${p.name}** (${p.username ?? '?'} · ${uid})`,
      files: [new AttachmentBuilder(png, { name: `art-${uid}.png` })],
      allowedMentions: NOPING
    });

    // Remove the player's previous art message if one exists
    await this.deleteMsg(p.artMsgId);

    // Record the new message ID on the player/game state
    this.s.engine.setArtMsg(uid, msg.id);

    // Cache the decoded image object, hosted attachment URL, and message ID
    this.cache.set(uid, {
      img: await loadImage(png),
      url: msg.attachments.first()?.url ?? null,
      msgId: msg.id
    });

    // Trigger downstream callbacks/UI updates
    this.s.engine.record('art.upload', { uid, msgId: msg.id });
    this.s.onArtChanged(uid);
    return msg.id;
  }

  async remove(uid) {
    // Look up player
    const p = this.s.engine.players.get(uid);
    if (!p?.artMsgId) return false;
    
    // Delete Art form log
    await this.deleteMsg(p.artMsgId);
    this.s.engine.setArtMsg(uid, null); this.cache.delete(uid); this.s.engine.record('art.remove', { uid });
    this.s.onArtChanged(uid);
    return true;
  }

  async deleteMsg(id) {
    if (!id) return;
    const ch = await this.s.chan('logger');
    await ch?.messages.delete(id).catch(() => {});
  }

  /** (Re)load one tank's art from its masterlogger message. */
  async load(uid) {
    const p = this.s.engine.players.get(uid);
    if (!p?.artMsgId) { this.cache.delete(uid); return null; }
    try {
      const ch = await this.s.chan('logger');
      const msg = await ch?.messages.fetch(p.artMsgId).catch(() => null);
      const att = msg?.attachments.first();
      if (!att) { this.cache.delete(uid); return null; }
      const res = await fetch(att.url);
      const img = await loadImage(Buffer.from(await res.arrayBuffer()));
      this.cache.set(uid, { img, url: att.url, msgId: p.artMsgId });
      return this.cache.get(uid);
    } catch (e) { this.s.error(e, `art load ${uid}`); return null; }
  }

  async loadAll() { for (const p of this.s.engine.players.values()) if (p.artMsgId) await this.load(p.id); this.s.boardForce = true; this.s.touchAll(); }
  imgs() { const m = new Map(); for (const [uid, v] of this.cache) m.set(uid, v.img); return m; }
  url(uid) { return this.cache.get(uid)?.url ?? null; }
  /** Deletes every art message (used when a game is reset). ids: message ids captured before the players were cleared. */
  async clear(ids) { for (const id of ids) await this.deleteMsg(id); this.cache.clear(); }
}
