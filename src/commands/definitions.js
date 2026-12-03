// Slash command definitions.
import { SlashCommandBuilder, PermissionFlagsBits } from 'discord.js';

export const commands = [
  // setup-server
  new SlashCommandBuilder()
    .setName('setup-server')
    .setDescription('Create/repair roles, channels and rooms (admin). You become the Host.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  
  // join
  new SlashCommandBuilder()
    .setName('join')
    .setDescription('Join the game and get your private player room'),
  
  // tank-art
  new SlashCommandBuilder()
    .setName('tank-art')
    .setDescription('Set your tank display art (shown on the board)')
    .addAttachmentOption((o) => o
      .setName('image')
      .setDescription('PNG, JPEG or WebP, max 5 MB')
      .setRequired(true)),
  
  // status
  new SlashCommandBuilder()
    .setName('status')
    .setDescription('Your private tank status'),
  
  // move
  new SlashCommandBuilder()
    .setName('move')
    .setDescription('Move tiles in a straight line (1 AP per tile)')
    .addStringOption((o) => o
      .setName('direction')
      .setDescription('Direction')
      .setRequired(true)
      .addChoices(...['up', 'down', 'left', 'right'].map((d) => ({ name: d, value: d }))))
    .addIntegerOption((o) => o
      .setName('amount')
      .setDescription('Tiles to move (default 1)')
      .setMinValue(1)
      .setMaxValue(15)),
  
  // attack
  new SlashCommandBuilder()
    .setName('attack')
    .setDescription('Deal 1 damage to a tank in range (1 AP)')
    .addStringOption((o) => o
      .setName('target')
      .setDescription('Pick a tank in your range')
      .setRequired(true)
      .setAutocomplete(true)),
  
  // upgrade-range
  new SlashCommandBuilder()
    .setName('upgrade-range')
    .setDescription('Invest AP toward a range upgrade')
    .addIntegerOption((o) => o.setName('ap').setDescription('AP to invest').setRequired(true).setMinValue(1).setMaxValue(20)),
  
  // heal
  new SlashCommandBuilder()
    .setName('heal')
    .setDescription('Gain 1 heart (3 AP, max 4)'),
  
  // transfer
  new SlashCommandBuilder()
    .setName('transfer')
    .setDescription('Send AP to a tank in range (free)')
    .addStringOption((o) => o
      .setName('target')
      .setDescription('Pick a tank in your range')
      .setRequired(true)
      .setAutocomplete(true))
    .addIntegerOption((o) => o.
      setName('ap')
      .setDescription('AP to send')
      .setRequired(true)
      .setMinValue(1)),
  
  // pass
  new SlashCommandBuilder()
    .setName('pass')
    .setDescription('Register as active without spending AP'),
  
  // vote
    new SlashCommandBuilder()
    .setName('vote')
    .setDescription('Jury: vote for a living tank (eliminated players)')
    .addUserOption((o) => o.setName('target').setDescription('Living player').setRequired(true)),
  
  // declare-world-peace
  new SlashCommandBuilder()
    .setName('declare-world-peace')
    .setDescription('Declare World Peace (3 or fewer tanks left)'),
  
  // board
  new SlashCommandBuilder()
    .setName('board')
    .setDescription('Render the battlefield with your range highlighted (private)'),
  
  // replay (host only)
  new SlashCommandBuilder()
    .setName('replay')
    .setDescription('Host: replay a game day by day (this game, or an archive/backup file)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addAttachmentOption((o) => o.setName('file').setDescription('Archive or backup JSON from #game-results / the backups thread (empty = this game)').setRequired(false)),

  // victory-board
  new SlashCommandBuilder()
    .setName('victory-board')
    .setDescription('Show the victory board'),
].map((c) => c.toJSON());
