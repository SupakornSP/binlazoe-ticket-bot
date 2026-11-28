import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
} from 'discord.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(__dirname, 'config.json');
const STATE_PATH = path.join(__dirname, 'state.json');

function loadConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

function loadState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    if (!parsed.guilds) parsed.guilds = {};
    return parsed;
  } catch {
    return { guilds: {} };
  }
}

function saveState(st) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(st, null, 2), 'utf8');
}

function getGuildState(st, guildId) {
  if (!st.guilds[guildId]) {
    st.guilds[guildId] = {
      categoryId: null,
      logChannelId: null,
      staffRoleIds: [],
      lastNumber: 0,
      tickets: {},
    };
  }
  return st.guilds[guildId];
}

const state = loadState();
const token = (process.env.DISCORD_TOKEN || '').trim();
if (!token) {
  console.error('❌ ไม่พบ DISCORD_TOKEN — กรุณาตั้ง Environment Variable ชื่อ DISCORD_TOKEN บนโฮสต์หรือในไฟล์ .env');
  process.exit(1);
}

const BUTTON_STYLES = {
  Primary: ButtonStyle.Primary,
  Secondary: ButtonStyle.Secondary,
  Success: ButtonStyle.Success,
  Danger: ButtonStyle.Danger,
};

function resolveAsset(relPath) {
  if (!relPath) return null;
  const full = path.resolve(__dirname, relPath);
  return fs.existsSync(full) ? full : null;
}

// แทนที่ {EMO:name:fallback} ด้วยอิโมจิ GIF ของเซิร์ฟเวอร์นั้นอัตโนมัติ (ถ้าดิสใหม่ยังไม่มี ใช้ fallback)
function renderText(text, guild) {
  if (!text) return '';
  return text.replace(/\{EMO:([A-Za-z0-9_]+):([^}]+)\}/g, (_, emoName, fallback) => {
    const found = guild?.emojis?.cache?.find((e) => e.name === emoName);
    if (found) return `<${found.animated ? 'a' : ''}:${found.name}:${found.id}>`;
    return fallback;
  });
}

function resolveButtonEmoji(guild, emojiName, fallback) {
  if (emojiName) {
    const found = guild?.emojis?.cache?.find((e) => e.name === emojiName);
    if (found) return found.id;
  }
  return fallback || undefined;
}

function isStaff(member, gState) {
  if (!member) return false;
  if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  return (gState.staffRoleIds || []).some((rid) => member.roles?.cache?.has(rid));
}

function buildPanelPayload(guild) {
  const cfg = loadConfig();
  const files = [];
  const embed = new EmbedBuilder()
    .setColor(cfg.accentColor || '#E10600')
    .setTitle(renderText(cfg.panel.title, guild))
    .setDescription(renderText(cfg.panel.description, guild))
    .setFooter({ text: cfg.panel.footer || cfg.shopName });

  const mascotFile = resolveAsset(cfg.mascotPath);
  if (mascotFile) {
    const name = path.basename(mascotFile);
    files.push(new AttachmentBuilder(mascotFile, { name }));
    embed.setThumbnail(`attachment://${name}`);
  }

  const bannerFile = resolveAsset(cfg.bannerPath);
  if (bannerFile) {
    const name = path.basename(bannerFile);
    files.push(new AttachmentBuilder(bannerFile, { name }));
    embed.setImage(`attachment://${name}`);
  }

  const row = new ActionRowBuilder();
  for (const [key, t] of Object.entries(cfg.types)) {
    const btn = new ButtonBuilder()
      .setCustomId(`ticket_open:${key}`)
      .setLabel(t.label)
      .setStyle(BUTTON_STYLES[t.style] ?? ButtonStyle.Secondary);
    const emo = resolveButtonEmoji(guild, t.emojiName, t.emojiFallback);
    if (emo) btn.setEmoji(emo);
    row.addComponents(btn);
  }

  return { embeds: [embed], components: [row], files };
}

function buildTicketActionRow(claimedByName = null) {
  const claimBtn = new ButtonBuilder()
    .setCustomId('ticket_claim')
    .setLabel(claimedByName ? `รับเรื่องโดย ${claimedByName}` : 'รับเรื่อง (แอดมิน)')
    .setEmoji('🙋')
    .setStyle(claimedByName ? ButtonStyle.Success : ButtonStyle.Primary)
    .setDisabled(Boolean(claimedByName));

  const closeBtn = new ButtonBuilder()
    .setCustomId('ticket_close_ask')
    .setLabel('ปิด Ticket')
    .setEmoji('🔒')
    .setStyle(ButtonStyle.Danger);

  return new ActionRowBuilder().addComponents(claimBtn, closeBtn);
}

async function generateTranscript(channel, shopName) {
  const all = [];
  let lastId;
  for (let i = 0; i < 3; i++) {
    const batch = await channel.messages.fetch({ limit: 100, ...(lastId ? { before: lastId } : {}) });
    if (batch.size === 0) break;
    all.push(...batch.values());
    lastId = batch.last().id;
    if (batch.size < 100) break;
  }
  all.reverse();

  const lines = [
    `==================================================`,
    `${shopName} · TICKET TRANSCRIPT`,
    `Server  : ${channel.guild.name} (${channel.guild.id})`,
    `Channel : #${channel.name} (${channel.id})`,
    `Exported: ${new Date().toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' })}`,
    `Messages: ${all.length}`,
    `==================================================`,
    '',
  ];

  for (const m of all) {
    const ts = new Date(m.createdTimestamp).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' });
    const author = `${m.author.tag} (${m.author.id})`;
    const body = m.content || (m.embeds.length ? `[Embed: ${m.embeds[0].title || 'embed'}]` : '');
    const atts = [...m.attachments.values()].map((a) => a.url).join(' ');
    lines.push(`[${ts}] ${author}: ${body}${atts ? ` | ไฟล์แนบ: ${atts}` : ''}`);
  }

  return Buffer.from(lines.join('\n'), 'utf8');
}

const commands = [
  new SlashCommandBuilder()
    .setName('ticket-setup')
    .setDescription('ตั้งค่าหมวด Ticket, ห้อง Log และยศแอดมินสำหรับเซิร์ฟเวอร์นี้')
    .addChannelOption((opt) =>
      opt.setName('category').setDescription('หมวดสำหรับสร้างห้อง Ticket (ไม่เลือก = สร้างใหม่ให้อัตโนมัติ)').addChannelTypes(ChannelType.GuildCategory).setRequired(false)
    )
    .addChannelOption((opt) =>
      opt.setName('log_channel').setDescription('ห้องสำหรับเก็บประวัติ Transcript (ไม่เลือก = ไม่ส่ง Log)').addChannelTypes(ChannelType.GuildText).setRequired(false)
    )
    .addRoleOption((opt) =>
      opt.setName('staff_role').setDescription('ยศแอดมินหลักที่เห็นและรับเรื่อง Ticket ได้').setRequired(false)
    )
    .addRoleOption((opt) =>
      opt.setName('staff_role_2').setDescription('ยศแอดมินเสริม (ไม่บังคับ)').setRequired(false)
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  new SlashCommandBuilder()
    .setName('ticket-panel')
    .setDescription('ส่งหน้า Panel เปิด Ticket ลงห้องนี้')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  new SlashCommandBuilder()
    .setName('ticket-add')
    .setDescription('เพิ่มสมาชิกเข้าห้อง Ticket นี้')
    .addUserOption((opt) => opt.setName('user').setDescription('สมาชิกที่ต้องการเพิ่ม').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),
  new SlashCommandBuilder()
    .setName('ticket-remove')
    .setDescription('นำสมาชิกออกจากห้อง Ticket นี้')
    .addUserOption((opt) => opt.setName('user').setDescription('สมาชิกที่ต้องการนำออก').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),
  new SlashCommandBuilder()
    .setName('ticket-close')
    .setDescription('ปิดห้อง Ticket นี้'),
];

async function syncGuildCommands(c, guildId) {
  const rest = new REST({ version: '10' }).setToken(token);
  await rest.put(Routes.applicationGuildCommands(c.user.id, guildId), {
    body: commands.map((cmd) => cmd.toJSON()),
  });
}

function createClient(withMessageContent) {
  const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages];
  if (withMessageContent) intents.push(GatewayIntentBits.MessageContent);
  return new Client({ intents });
}

let client = createClient(true);

function attachHandlers(c) {
  c.once('clientReady', async () => {
    console.log(`✅ ออนไลน์แล้ว: ${c.user.tag} (อยู่ใน ${c.guilds.cache.size} เซิร์ฟเวอร์)`);
    for (const [gid, g] of c.guilds.cache) {
      try {
        await syncGuildCommands(c, gid);
        console.log(`✅ ลงทะเบียนคำสั่งในเซิร์ฟ: ${g.name} (${gid})`);
      } catch (err) {
        console.error(`⚠️ ลงทะเบียนคำสั่งใน ${g.name} ไม่สำเร็จ:`, err.message);
      }
    }
    console.log('💡 ในดิสใหม่: พิมพ์ /ticket-setup เพื่อตั้งค่า แล้วพิมพ์ /ticket-panel ในห้อง Ticket ได้เลย!');
  });

  // ถ้าย้ายหรือเชิญบอทเข้าเซิร์ฟใหม่ ลงทะเบียนคำสั่งให้ทันทีอัตโนมัติ
  c.on('guildCreate', async (guild) => {
    try {
      await syncGuildCommands(c, guild.id);
      console.log(`🆕 เข้าเซิร์ฟใหม่และลงทะเบียนคำสั่งแล้ว: ${guild.name} (${guild.id})`);
    } catch (err) {
      console.error(`⚠️ sync guildCreate ล้มเหลว:`, err.message);
    }
  });

  c.on('interactionCreate', handleInteraction);
  c.on('error', (err) => console.error('⚠️ Client error:', err.message));
}

async function ensureTicketCategory(guild, gState, cfg) {
  if (gState.categoryId && guild.channels.cache.has(gState.categoryId)) {
    return gState.categoryId;
  }
  const existing = guild.channels.cache.find(
    (ch) => ch.type === ChannelType.GuildCategory && (ch.name.toLowerCase().includes('tickets') || ch.name === cfg.defaultTicketCategoryName)
  );
  if (existing) {
    gState.categoryId = existing.id;
    saveState(state);
    return existing.id;
  }
  const created = await guild.channels.create({
    name: cfg.defaultTicketCategoryName || '[𝑡𝑖𝑐𝑘𝑒𝑡𝑠]',
    type: ChannelType.GuildCategory,
    permissionOverwrites: [{ id: guild.id, deny: [PermissionFlagsBits.ViewChannel] }],
  });
  gState.categoryId = created.id;
  saveState(state);
  return created.id;
}

async function handleInteraction(interaction) {
  try {
    if (!interaction.guild) return;
    const cfg = loadConfig();
    const gState = getGuildState(state, interaction.guildId);

    // ---------- Slash Commands ----------
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === 'ticket-setup') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const cat = interaction.options.getChannel('category');
        const logCh = interaction.options.getChannel('log_channel');
        const r1 = interaction.options.getRole('staff_role');
        const r2 = interaction.options.getRole('staff_role_2');

        if (cat) gState.categoryId = cat.id;
        else await ensureTicketCategory(interaction.guild, gState, cfg);

        if (logCh) gState.logChannelId = logCh.id;

        const staffIds = [r1?.id, r2?.id].filter(Boolean);
        if (staffIds.length > 0) gState.staffRoleIds = [...new Set(staffIds)];

        saveState(state);

        const summary = [
          '✅ **ตั้งค่า Ticket สำหรับเซิร์ฟเวอร์นี้เรียบร้อย!**',
          `• หมวดเก็บ Ticket: ${gState.categoryId ? `<#${gState.categoryId}>` : 'สร้างอัตโนมัติ'}`,
          `• ห้องเก็บ Transcript Log: ${gState.logChannelId ? `<#${gState.logChannelId}>` : 'ยังไม่ได้ตั้ง (ไม่ส่ง Log)'}`,
          `• ยศแอดมิน: ${gState.staffRoleIds.length ? gState.staffRoleIds.map((id) => `<@&${id}>`).join(', ') : 'ใช้สิทธิ์ Administrator อัตโนมัติ'}`,
          '',
          '👉 ขั้นต่อไป: ไปที่ห้องเปิด Ticket แล้วพิมพ์ **`/ticket-panel`** ได้เลยครับ!',
        ].join('\n');

        return interaction.editReply({ content: summary });
      }

      if (interaction.commandName === 'ticket-panel') {
        if (!isStaff(interaction.member, gState)) {
          return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้นครับ', flags: MessageFlags.Ephemeral });
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const payload = buildPanelPayload(interaction.guild);
        await interaction.channel.send(payload);
        return interaction.editReply({ content: '✅ ส่งหน้า Panel เปิด Ticket ลงห้องนี้เรียบร้อยแล้วครับ!' });
      }

      if (interaction.commandName === 'ticket-add') {
        const rec = gState.tickets[interaction.channelId];
        if (!rec) return interaction.reply({ content: '❌ ใช้คำสั่งนี้ได้เฉพาะในห้อง Ticket เท่านั้นครับ', flags: MessageFlags.Ephemeral });
        const target = interaction.options.getUser('user', true);
        await interaction.channel.permissionOverwrites.edit(target.id, {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
          AttachFiles: true,
          EmbedLinks: true,
        });
        return interaction.reply({ content: `✅ เพิ่ม <@${target.id}> เข้าห้อง Ticket เรียบร้อยครับ` });
      }

      if (interaction.commandName === 'ticket-remove') {
        const rec = gState.tickets[interaction.channelId];
        if (!rec) return interaction.reply({ content: '❌ ใช้คำสั่งนี้ได้เฉพาะในห้อง Ticket เท่านั้นครับ', flags: MessageFlags.Ephemeral });
        const target = interaction.options.getUser('user', true);
        await interaction.channel.permissionOverwrites.delete(target.id).catch(() => {});
        return interaction.reply({ content: `✅ นำ <@${target.id}> ออกจากห้อง Ticket เรียบร้อยครับ` });
      }

      if (interaction.commandName === 'ticket-close') {
        const rec = gState.tickets[interaction.channelId];
        if (!rec) return interaction.reply({ content: '❌ ใช้คำสั่งนี้ได้เฉพาะในห้อง Ticket เท่านั้นครับ', flags: MessageFlags.Ephemeral });
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('ticket_close_confirm').setLabel('ยืนยันปิด Ticket').setEmoji('✅').setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId('ticket_close_cancel').setLabel('ยกเลิก').setEmoji('❌').setStyle(ButtonStyle.Secondary)
        );
        return interaction.reply({ content: '⚠️ ต้องการปิด Ticket นี้ใช่ไหมครับ?', components: [row] });
      }
    }

    // ---------- Buttons ----------
    if (!interaction.isButton()) return;
    const id = interaction.customId;

    // 1) เปิด Ticket ใหม่
    if (id.startsWith('ticket_open:')) {
      const typeKey = id.split(':')[1];
      const typeInfo = cfg.types[typeKey] || Object.values(cfg.types)[0];

      const existingEntry = Object.entries(gState.tickets).find(
        ([chId, info]) => info.userId === interaction.user.id && !info.closed && interaction.guild.channels.cache.has(chId)
      );
      if (existingEntry) {
        return interaction.reply({
          content: `⚠️ คุณมี Ticket เปิดอยู่แล้วที่ <#${existingEntry[0]}> ครับ กรุณาใช้งานห้องเดิมก่อนนะ`,
          flags: MessageFlags.Ephemeral,
        });
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const categoryId = await ensureTicketCategory(interaction.guild, gState, cfg);

      let nextNum = Number(gState.lastNumber || 0) + 1;
      const existingNames = new Set(interaction.guild.channels.cache.map((c) => c.name));
      while (existingNames.has(`ticket-${String(nextNum).padStart(4, '0')}`) || existingNames.has(`ticket-${String(nextNum).padStart(4, '0')}✅`)) {
        nextNum++;
      }
      const padded = String(nextNum).padStart(4, '0');
      const chName = `ticket-${padded}`;

      const overwrites = [
        { id: interaction.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        {
          id: interaction.user.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.EmbedLinks,
          ],
        },
        {
          id: client.user.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ManageChannels,
            PermissionFlagsBits.ManageMessages,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.AttachFiles,
          ],
        },
      ];
      for (const rid of gState.staffRoleIds || []) {
        if (interaction.guild.roles.cache.has(rid)) {
          overwrites.push({
            id: rid,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ReadMessageHistory,
              PermissionFlagsBits.AttachFiles,
              PermissionFlagsBits.EmbedLinks,
              PermissionFlagsBits.ManageMessages,
            ],
          });
        }
      }

      const ticketCh = await interaction.guild.channels.create({
        name: chName,
        type: ChannelType.GuildText,
        parent: categoryId,
        topic: `Ticket #${padded} | ผู้เปิด: ${interaction.user.tag} (${interaction.user.id}) | หัวข้อ: ${typeInfo.label}`,
        permissionOverwrites: overwrites,
      });

      gState.lastNumber = nextNum;
      gState.tickets[ticketCh.id] = {
        number: padded,
        userId: interaction.user.id,
        userTag: interaction.user.tag,
        typeKey,
        typeLabel: typeInfo.label,
        openedAt: new Date().toISOString(),
        claimedBy: null,
        closed: false,
      };
      saveState(state);

      const staffPing = (gState.staffRoleIds || [])
        .filter((rid) => interaction.guild.roles.cache.has(rid))
        .map((rid) => `<@&${rid}>`)
        .join(' ');

      const welcomeEmbed = new EmbedBuilder()
        .setColor(cfg.accentColor || '#E10600')
        .setTitle(renderText(typeInfo.title, interaction.guild))
        .setDescription(
          `สวัสดีครับ <@${interaction.user.id}> ยินดีต้อนรับสู่ **${cfg.shopName}**\n\n${renderText(typeInfo.guide, interaction.guild)}\n\n> ${renderText('{EMO:bz_alert:⚠️}', interaction.guild)} แอดมินจะเข้ามาตอบในห้องนี้เร็วที่สุดครับ`
        )
        .addFields(
          { name: 'หมายเลข Ticket', value: `\`#${padded}\``, inline: true },
          { name: 'หัวข้อ', value: typeInfo.label, inline: true },
          { name: 'สถานะ', value: '🟢 รอแอดมินรับเรื่อง', inline: true }
        )
        .setTimestamp();

      const files = [];
      const mascotFile = resolveAsset(cfg.mascotPath);
      if (mascotFile) {
        const name = path.basename(mascotFile);
        files.push(new AttachmentBuilder(mascotFile, { name }));
        welcomeEmbed.setThumbnail(`attachment://${name}`);
      }

      await ticketCh.send({
        content: `<@${interaction.user.id}> ${staffPing}`.trim(),
        embeds: [welcomeEmbed],
        components: [buildTicketActionRow(null)],
        files,
      });

      return interaction.editReply({ content: `✅ เปิดห้อง Ticket เรียบร้อยแล้วครับ → <#${ticketCh.id}>` });
    }

    // 2) แอดมินกดรับเรื่อง
    if (id === 'ticket_claim') {
      if (!isStaff(interaction.member, gState)) {
        return interaction.reply({ content: '❌ ปุ่มนี้สำหรับแอดมินเท่านั้นครับ', flags: MessageFlags.Ephemeral });
      }
      const rec = gState.tickets[interaction.channelId];
      if (!rec) return interaction.reply({ content: '❌ ไม่พบข้อมูล Ticket นี้', flags: MessageFlags.Ephemeral });

      rec.claimedBy = interaction.user.id;
      saveState(state);

      const oldEmbed = interaction.message.embeds[0];
      const updated = oldEmbed ? EmbedBuilder.from(oldEmbed) : new EmbedBuilder().setColor(cfg.accentColor || '#E10600');
      const fields = updated.data.fields || [];
      const statusIdx = fields.findIndex((f) => f.name === 'สถานะ');
      if (statusIdx >= 0) fields[statusIdx] = { name: 'สถานะ', value: `🛠️ ดูแลโดย <@${interaction.user.id}>`, inline: true };
      updated.setFields(fields);

      await interaction.update({
        embeds: [updated],
        components: [buildTicketActionRow(interaction.member.displayName)],
      });
      return interaction.channel.send({ content: `🙋 แอดมิน <@${interaction.user.id}> รับเรื่อง Ticket นี้แล้วครับ` });
    }

    // 3) ขอยืนยันปิด Ticket
    if (id === 'ticket_close_ask') {
      const rec = gState.tickets[interaction.channelId];
      if (!rec) return interaction.reply({ content: '❌ ไม่พบข้อมูล Ticket นี้', flags: MessageFlags.Ephemeral });
      if (interaction.user.id !== rec.userId && !isStaff(interaction.member, gState)) {
        return interaction.reply({ content: '❌ เฉพาะเจ้าของ Ticket หรือแอดมินเท่านั้นที่ปิดได้ครับ', flags: MessageFlags.Ephemeral });
      }
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ticket_close_confirm').setLabel('ยืนยันปิด Ticket').setEmoji('✅').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('ticket_close_cancel').setLabel('ยกเลิก').setEmoji('❌').setStyle(ButtonStyle.Secondary)
      );
      return interaction.reply({ content: '⚠️ ต้องการปิด Ticket นี้ใช่ไหมครับ?', components: [row] });
    }

    if (id === 'ticket_close_cancel') {
      return interaction.message.delete().catch(() => interaction.update({ content: 'ยกเลิกแล้วครับ', components: [] }));
    }

    // 4) ยืนยันปิด Ticket + ส่ง Transcript เข้าห้อง Log (ถ้าตั้งค่าไว้)
    if (id === 'ticket_close_confirm') {
      const rec = gState.tickets[interaction.channelId];
      if (!rec) return interaction.reply({ content: '❌ ไม่พบข้อมูล Ticket นี้', flags: MessageFlags.Ephemeral });

      await interaction.deferUpdate();
      await interaction.message.delete().catch(() => {});

      rec.closed = true;
      rec.closedBy = interaction.user.id;
      rec.closedAt = new Date().toISOString();
      saveState(state);

      await interaction.channel.permissionOverwrites
        .edit(rec.userId, { ViewChannel: false, SendMessages: false })
        .catch(() => {});

      if (!interaction.channel.name.endsWith('✅')) {
        await interaction.channel.setName(`${interaction.channel.name}✅`).catch(() => {});
      }

      const logCh = gState.logChannelId ? interaction.guild.channels.cache.get(gState.logChannelId) : null;
      if (logCh) {
        try {
          const buf = await generateTranscript(interaction.channel, cfg.shopName);
          const logEmbed = new EmbedBuilder()
            .setColor('#2B2D31')
            .setTitle(`🗂️ ปิด Ticket #${rec.number}`)
            .addFields(
              { name: 'ผู้เปิด', value: `<@${rec.userId}> (\`${rec.userTag}\`)`, inline: true },
              { name: 'หัวข้อ', value: rec.typeLabel, inline: true },
              { name: 'ปิดโดย', value: `<@${interaction.user.id}>`, inline: true },
              { name: 'แอดมินรับเรื่อง', value: rec.claimedBy ? `<@${rec.claimedBy}>` : '-', inline: true }
            )
            .setTimestamp();
          await logCh.send({
            embeds: [logEmbed],
            files: [new AttachmentBuilder(buf, { name: `transcript-ticket-${rec.number}.txt` })],
          });
        } catch (e) {
          console.error('⚠️ ส่ง transcript ไม่สำเร็จ:', e.message);
        }
      }

      const staffRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ticket_reopen').setLabel('เปิด Ticket อีกครั้ง').setEmoji('🔓').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('ticket_delete').setLabel('ลบห้องถาวร').setEmoji('🗑️').setStyle(ButtonStyle.Danger)
      );
      const logNote = logCh ? ` · บันทึก Log ลง <#${logCh.id}> แล้วครับ` : '';
      const closedEmbed = new EmbedBuilder()
        .setColor('#2B2D31')
        .setDescription(`🔒 ปิด Ticket โดย <@${interaction.user.id}> เรียบร้อยแล้ว${logNote}`);

      return interaction.channel.send({ embeds: [closedEmbed], components: [staffRow] });
    }

    // 5) เปิด Ticket อีกครั้ง
    if (id === 'ticket_reopen') {
      if (!isStaff(interaction.member, gState)) {
        return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้นครับ', flags: MessageFlags.Ephemeral });
      }
      const rec = gState.tickets[interaction.channelId];
      if (!rec) return interaction.reply({ content: '❌ ไม่พบข้อมูล Ticket นี้', flags: MessageFlags.Ephemeral });

      rec.closed = false;
      saveState(state);

      await interaction.channel.permissionOverwrites
        .edit(rec.userId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true })
        .catch(() => {});
      if (interaction.channel.name.endsWith('✅')) {
        await interaction.channel.setName(interaction.channel.name.replace(/✅$/, '')).catch(() => {});
      }
      await interaction.message.delete().catch(() => {});
      return interaction.channel.send({ content: `🔓 แอดมิน <@${interaction.user.id}> เปิด Ticket นี้ใหม่อีกครั้งแล้วครับ <@${rec.userId}>` });
    }

    // 6) ลบห้องถาวร
    if (id === 'ticket_delete') {
      if (!isStaff(interaction.member, gState)) {
        return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้นครับ', flags: MessageFlags.Ephemeral });
      }
      await interaction.reply({ content: '🗑️ กำลังลบห้อง Ticket นี้ใน 3 วินาที...' });
      delete gState.tickets[interaction.channelId];
      saveState(state);
      setTimeout(() => interaction.channel.delete('ลบ Ticket โดยแอดมิน').catch(() => {}), 3000);
    }
  } catch (err) {
    console.error('❌ Interaction error:', err);
    if (interaction.isRepliable()) {
      const msg = { content: `❌ เกิดข้อผิดพลาด: ${err.message}`, flags: MessageFlags.Ephemeral };
      if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
      else await interaction.reply(msg).catch(() => {});
    }
  }
}

process.on('unhandledRejection', (err) => console.error('⚠️ Unhandled rejection:', err));

async function start() {
  attachHandlers(client);
  try {
    await client.login(token);
  } catch (err) {
    if (String(err?.message || '').toLowerCase().includes('disallowed intents')) {
      console.warn('⚠️ ยังไม่ได้เปิด Message Content Intent ใน Developer Portal — กำลังสลับเข้าโหมดมาตรฐานให้แทน...');
      client.destroy();
      client = createClient(false);
      attachHandlers(client);
      await client.login(token);
    } else {
      throw err;
    }
  }
}

start();
