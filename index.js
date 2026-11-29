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
      welcome: {
        channelId: null,
        readChannelId: null,
        roleChannelId: null,
      },
      shop: {
        status: 'open',
        channelId: null,
        messageId: null,
        controlChannelId: null,
        controlMessageId: null,
      },
    };
  }
  if (!st.guilds[guildId].welcome) {
    st.guilds[guildId].welcome = { channelId: null, readChannelId: null, roleChannelId: null };
  }
  if (!st.guilds[guildId].shop) {
    st.guilds[guildId].shop = {
      status: 'open',
      channelId: null,
      messageId: null,
      controlChannelId: null,
      controlMessageId: null,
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
  const staffIds = getEffectiveStaffRoleIds(member.guild, gState);
  return staffIds.some((rid) => member.roles?.cache?.has(rid));
}

// กู้คืนข้อมูล Ticket อัตโนมัติจาก topic/ชื่อห้อง (ใช้ได้แม้หลัง Deploy ใหม่บน MinNu.Cloud)
function resolveTicketRecord(channel, gState) {
  if (!channel) return null;
  if (gState.tickets[channel.id]) return gState.tickets[channel.id];

  const topic = channel.topic || '';
  const m = topic.match(/Ticket\s*#(\d+)\s*\|\s*ผู้เปิด:\s*(.+?)\s*\((\d+)\)\s*\|\s*หัวข้อ:\s*(.+)/i);
  if (m) {
    const rec = {
      number: m[1],
      userTag: m[2].trim(),
      userId: m[3],
      typeKey: 'order',
      typeLabel: m[4].trim(),
      openedAt: channel.createdAt ? channel.createdAt.toISOString() : new Date().toISOString(),
      claimedBy: null,
      closed: channel.name.endsWith('✅'),
    };
    gState.tickets[channel.id] = rec;
    saveState(state);
    return rec;
  }

  if (channel.name?.startsWith('ticket-')) {
    const userOw = channel.permissionOverwrites?.cache?.find(
      (ow) => ow.type === 1 && ow.id !== client.user?.id
    );
    const rec = {
      number: '0000',
      userTag: 'unknown',
      userId: userOw?.id || '0',
      typeKey: 'order',
      typeLabel: 'Ticket',
      openedAt: channel.createdAt ? channel.createdAt.toISOString() : new Date().toISOString(),
      claimedBy: null,
      closed: channel.name.endsWith('✅'),
    };
    gState.tickets[channel.id] = rec;
    saveState(state);
    return rec;
  }

  return null;
}

// ============================================================
//  1) TICKET PANEL BUILDER (มินิมอลคลีน · ข้อความสั้น · รูปใหญ่เต็มกรอบ)
// ============================================================
function buildTicketPanelPayload(guild, imageChoice = 'gif') {
  const cfg = loadConfig();
  const files = [];
  const embed = new EmbedBuilder()
    .setColor(cfg.accentColor || '#E10600')
    .setTitle(renderText(cfg.panel.title, guild))
    .setDescription(renderText(cfg.panel.description, guild))
    .setFooter({ text: cfg.panel.footer || cfg.shopName });

  const chosenPath = imageChoice === 'mascot' ? cfg.mascotPath : cfg.bannerPath;
  const imgFile = resolveAsset(chosenPath) || resolveAsset(cfg.bannerPath) || resolveAsset(cfg.mascotPath);
  if (imgFile) {
    const name = path.basename(imgFile);
    files.push(new AttachmentBuilder(imgFile, { name }));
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

function buildTicketActionRow(guild, claimedByName = null) {
  const claimBtn = new ButtonBuilder()
    .setCustomId('ticket_claim')
    .setLabel(claimedByName ? `รับเรื่องโดย ${claimedByName}` : 'รับเรื่อง (แอดมิน)')
    .setStyle(claimedByName ? ButtonStyle.Secondary : ButtonStyle.Danger)
    .setDisabled(Boolean(claimedByName));
  const claimEmo = resolveButtonEmoji(guild, 'blz_h_ready', '🙋');
  if (claimEmo) claimBtn.setEmoji(claimEmo);

  const closeBtn = new ButtonBuilder()
    .setCustomId('ticket_close_ask')
    .setLabel('ปิด Ticket')
    .setStyle(ButtonStyle.Secondary);
  const closeEmo = resolveButtonEmoji(guild, 'blz_h_wave', '🔒');
  if (closeEmo) closeBtn.setEmoji(closeEmo);

  return new ActionRowBuilder().addComponents(claimBtn, closeBtn);
}

function makeTicketChannelSlug(member, user) {
  const raw = (member?.displayName || user?.username || 'user').normalize('NFKC');
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9\u0E00-\u0E7F]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || String(user?.id || 'member').slice(-6);
}

// ============================================================
//  2) ROLE CLAIM PANEL BUILDER (มินิมอลคลีน)
// ============================================================
function buildRolePanelPayload(guild, role, customTitle, customLabel) {
  const cfg = loadConfig();
  const rp = cfg.rolePanel || {};
  const files = [];

  const title = renderText(customTitle || rp.title || 'Verify · รับยศ', guild);
  const desc = renderText(rp.description || '╰ ╮ ‧ กดปุ่มด้านล่างเพื่อรับยศ ✨', guild);

  const embed = new EmbedBuilder()
    .setColor(rp.accentColor || cfg.accentColor || '#3B82F6')
    .setTitle(title)
    .setDescription(desc)
    .setFooter({ text: rp.footer || cfg.shopName });

  const roleImg = resolveAsset(cfg.roleBannerPath) || resolveAsset(cfg.mascotPath);
  if (roleImg) {
    const name = path.basename(roleImg);
    files.push(new AttachmentBuilder(roleImg, { name }));
    embed.setImage(`attachment://${name}`);
  }

  const btn = new ButtonBuilder()
    .setCustomId(`role_claim:${role.id}`)
    .setLabel(customLabel || rp.buttonLabel || `รับยศ`)
    .setStyle(BUTTON_STYLES[rp.buttonStyle] ?? ButtonStyle.Primary);
  const emo = resolveButtonEmoji(guild, rp.emojiName, rp.emojiFallback || '✅');
  if (emo) btn.setEmoji(emo);

  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(btn)], files };
}

function findChannelByHints(guild, hints, type = ChannelType.GuildText) {
  if (!guild) return null;
  return (
    guild.channels.cache.find((ch) => {
      if (ch.type !== type) return false;
      const n = (ch.name || '').toLowerCase();
      return hints.some((h) => n.includes(h.toLowerCase()));
    }) || null
  );
}

function getEffectiveLogChannel(guild, gState) {
  if (gState.logChannelId && guild.channels.cache.has(gState.logChannelId)) {
    return guild.channels.cache.get(gState.logChannelId);
  }
  return findChannelByHints(guild, ['ticket-log', 'ticketlog']);
}

function getEffectiveStaffRoleIds(guild, gState) {
  const saved = (gState.staffRoleIds || []).filter((rid) => guild.roles.cache.has(rid));
  if (saved.length > 0) return saved;
  return guild.roles.cache
    .filter((r) => !r.managed && /owner|admin|𝑜𝑤𝑛𝑒𝑟|𝑎𝑑𝑚𝑖𝑛|𝑂𝑤𝑛𝑒𝑟|𝐴𝑑𝑚𝑖𝑛/i.test(r.name))
    .map((r) => r.id);
}

function getEffectiveWelcomeChannel(guild, gState) {
  if (gState.welcome?.channelId && guild.channels.cache.has(gState.welcome.channelId)) {
    return guild.channels.cache.get(gState.welcome.channelId);
  }
  return findChannelByHints(guild, ['𝑤𝑒𝑙𝑐𝑜𝑚𝑒', 'welcome']);
}

function getEffectiveStatusChannel(guild, gState) {
  if (gState.shop?.channelId && guild.channels.cache.has(gState.shop.channelId)) {
    return guild.channels.cache.get(gState.shop.channelId);
  }
  if (!guild) return null;
  return (
    guild.channels.cache.find((ch) => {
      if (ch.type !== ChannelType.GuildText) return false;
      const n = (ch.name || '').toLowerCase();
      if (n.includes('ควบคุม') || n.includes('shop-control')) return false;
      return ['𝑠𝑡𝑎𝑡𝑢𝑠', 'status', 'จระเข้', 'สถานะร้าน'].some((h) => n.includes(h.toLowerCase()));
    }) || null
  );
}

function getEffectiveControlChannel(guild, gState) {
  if (gState.shop?.controlChannelId && guild.channels.cache.has(gState.shop.controlChannelId)) {
    return guild.channels.cache.get(gState.shop.controlChannelId);
  }
  return findChannelByHints(guild, ['ควบคุมสถานะ', 'เปิดปิด-ควบคุม', 'shop-control']);
}

function getEffectiveTicketPanelChannel(guild) {
  if (!guild) return null;
  return (
    guild.channels.cache.find((ch) => {
      if (ch.type !== ChannelType.GuildText) return false;
      const n = (ch.name || '').toLowerCase();
      if (n.includes('ticket-log') || n.includes('ticketlog') || n.startsWith('ticket-')) return false;
      return n.includes('𝑡𝑖𝑐𝑘𝑒𝑡') || n.includes('ticket');
    }) || null
  );
}

// ============================================================
//  4) SHOP STATUS SYSTEM (เปิดร้าน / ให้อาหารจระเข้เดี๋ยวมา / ปิดร้าน)
// ============================================================
function buildShopStatusPayload(guild, statusKey = 'open', pingEveryone = true) {
  const cfg = loadConfig();
  const map = cfg.shopStatus || {};
  const st = map[statusKey] || map.open;
  const files = [];

  const ticketCh = getEffectiveTicketPanelChannel(guild);
  const ticketMention = ticketCh ? `<#${ticketCh.id}>` : '`#🎫-𝑡𝑖𝑐𝑘𝑒𝑡`';

  const title = renderText(st.title, guild);
  const desc = renderText(st.description, guild).replaceAll('{TICKET}', ticketMention);

  const embed = new EmbedBuilder()
    .setColor(st.color || cfg.accentColor || '#22C55E')
    .setAuthor({
      name: cfg.shopName,
      iconURL: guild.iconURL({ size: 128 }) || undefined,
    })
    .setTitle(title)
    .setDescription(desc)
    .setFooter({ text: cfg.brandFooter || 'BINLAZOEEMPIRE ✦ ALL PLAYER IS KING WEAPON' });

  const imgFile = resolveAsset(st.bannerPath);
  if (imgFile) {
    const name = path.basename(imgFile);
    files.push(new AttachmentBuilder(imgFile, { name }));
    embed.setImage(`attachment://${name}`);
  }

  return pingEveryone
    ? { content: '@everyone', allowedMentions: { parse: ['everyone'] }, embeds: [embed], files }
    : { embeds: [embed], files };
}

function buildShopControlPayload(guild, currentStatusKey = 'open', statusChannelId = null) {
  const cfg = loadConfig();
  const map = cfg.shopStatus || {};
  const keys = ['open', 'croc', 'closed'];
  const cur = map[currentStatusKey] || map.open;
  const curBadge = `${cur.emojiFallback || '•'} **${cur.label}**`;
  const chLine = statusChannelId ? `\n╰ ╮ ‧ ห้องแสดงสถานะ: <#${statusChannelId}>` : '';

  const embed = new EmbedBuilder()
    .setColor(cur.color || '#22C55E')
    .setTitle('🎛️ แผงควบคุมสถานะร้าน · BINLAZOE STORE')
    .setDescription(
      `╰ ╮ ‧ สถานะปัจจุบัน: ${curBadge}${chLine}\n╰ ╮ ‧ กดปุ่มด้านล่างเพื่อสลับสถานะได้ทันที (แจ้งเตือน @everyone + อัปเดตการ์ด + เปลี่ยนชื่อห้องอัตโนมัติ)`
    )
    .setFooter({ text: 'เฉพาะแอดมิน · กดใช้งานได้ทั้งคอมและมือถือ' });

  const row = new ActionRowBuilder();
  for (const key of keys) {
    const st = map[key];
    if (!st) continue;
    const btn = new ButtonBuilder()
      .setCustomId(`shop_set:${key}`)
      .setLabel(st.label)
      .setStyle(BUTTON_STYLES[st.buttonStyle] ?? ButtonStyle.Secondary);
    const emo = resolveButtonEmoji(guild, st.emojiName, st.emojiFallback);
    if (emo) btn.setEmoji(emo);
    row.addComponents(btn);
  }

  return { embeds: [embed], components: [row] };
}

async function ensureShopStatusChannel(guild, gState, explicitChannel = null) {
  if (explicitChannel) {
    gState.shop.channelId = explicitChannel.id;
    saveState(state);
    return explicitChannel;
  }
  const existing = getEffectiveStatusChannel(guild, gState);
  if (existing) {
    gState.shop.channelId = existing.id;
    saveState(state);
    return existing;
  }

  const cfg = loadConfig();
  const initialName = cfg.shopStatus?.open?.channelName || '🟢・𝑠𝑡𝑎𝑡𝑢𝑠-𝑜𝑝𝑒𝑛';
  const communityCat = findChannelByHints(guild, ['𝑐𝑜𝑚𝑚𝑢𝑛𝑖𝑡𝑦', 'community'], ChannelType.GuildCategory);

  const overwrites = [
    {
      id: guild.id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
      deny: [
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.AddReactions,
        PermissionFlagsBits.CreatePublicThreads,
        PermissionFlagsBits.CreatePrivateThreads,
      ],
    },
    {
      id: client.user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.MentionEveryone,
      ],
    },
  ];
  for (const rid of getEffectiveStaffRoleIds(guild, gState)) {
    if (guild.roles.cache.has(rid)) {
      overwrites.push({
        id: rid,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ReadMessageHistory],
      });
    }
  }

  const created = await guild.channels.create({
    name: initialName,
    type: ChannelType.GuildText,
    parent: communityCat?.id || undefined,
    position: 0,
    topic: 'สถานะเปิด-ปิดร้าน BINLAZOE STORE (อัปเดตอัตโนมัติโดยบอท)',
    permissionOverwrites: overwrites,
  });

  gState.shop.channelId = created.id;
  saveState(state);
  return created;
}

async function ensureShopControlChannel(guild, gState) {
  const existing = getEffectiveControlChannel(guild, gState);
  if (existing) {
    gState.shop.controlChannelId = existing.id;
    saveState(state);
    return existing;
  }

  const staffCat = findChannelByHints(guild, ['𝑠𝑡𝑎𝑓𝑓', 'staff'], ChannelType.GuildCategory);
  const overwrites = [
    { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
    {
      id: client.user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.MentionEveryone,
      ],
    },
  ];
  for (const rid of getEffectiveStaffRoleIds(guild, gState)) {
    if (guild.roles.cache.has(rid)) {
      overwrites.push({
        id: rid,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ManageMessages,
          PermissionFlagsBits.ReadMessageHistory,
        ],
      });
    }
  }

  const created = await guild.channels.create({
    name: '🎛️-เปิดปิด-ควบคุมสถานะร้าน',
    type: ChannelType.GuildText,
    parent: staffCat?.id || undefined,
    topic: 'ห้องแอดมินสำหรับกด เปิดร้าน / ให้อาหารจระเข้ / ปิดร้าน (เห็นเฉพาะ Staff Only)',
    permissionOverwrites: overwrites,
  });

  gState.shop.controlChannelId = created.id;
  saveState(state);
  return created;
}

async function upsertShopControlPanel(guild, gState, statusKey, statusChannelId) {
  const ctrlCh = await ensureShopControlChannel(guild, gState);
  const payload = buildShopControlPayload(guild, statusKey, statusChannelId);

  let existingMsg = null;
  if (gState.shop.controlMessageId) {
    existingMsg = await ctrlCh.messages.fetch(gState.shop.controlMessageId).catch(() => null);
  }
  if (!existingMsg) {
    const recent = await ctrlCh.messages.fetch({ limit: 15 }).catch(() => null);
    if (recent) {
      existingMsg = recent.find((m) => m.author.id === client.user.id && m.components.length > 0) || null;
    }
  }

  if (existingMsg) {
    await existingMsg.edit(payload);
    gState.shop.controlMessageId = existingMsg.id;
  } else {
    const sent = await ctrlCh.send(payload);
    gState.shop.controlMessageId = sent.id;
  }
  saveState(state);
  return ctrlCh;
}

const RENAME_WINDOW_MS = 10 * 60 * 1000 + 15 * 1000; // 10 นาที 15 วิ (เผื่อระยะปลอดภัยของ Discord 2 ครั้ง/10 นาที)
const shopRenameTrackers = new Map();

function getRenameTracker(channelId) {
  if (!shopRenameTrackers.has(channelId)) {
    shopRenameTrackers.set(channelId, { timestamps: [], timer: null, targetName: null, inFlight: false });
  }
  const tr = shopRenameTrackers.get(channelId);
  const now = Date.now();
  tr.timestamps = tr.timestamps.filter((t) => now - t < RENAME_WINDOW_MS);
  return tr;
}

function scheduleNextRenameFlush(channel, tr) {
  if (tr.timer || !tr.targetName) return;
  const now = Date.now();
  tr.timestamps = tr.timestamps.filter((t) => now - t < RENAME_WINDOW_MS);
  const waitMs = tr.timestamps.length >= 2
    ? Math.max(5000, tr.timestamps[0] + RENAME_WINDOW_MS - now)
    : 3000;
  tr.timer = setTimeout(async () => {
    tr.timer = null;
    if (!tr.targetName || tr.inFlight) return;
    const desired = tr.targetName;
    if (channel.name === desired) {
      tr.targetName = null;
      return;
    }
    await executeSmartRename(channel, desired);
  }, waitMs);
}

async function executeSmartRename(channel, desiredName) {
  const tr = getRenameTracker(channel.id);
  if (!desiredName || channel.name === desiredName) {
    tr.targetName = null;
    if (tr.timer) { clearTimeout(tr.timer); tr.timer = null; }
    return { status: 'same', waitMin: 0 };
  }

  // จำชื่อล่าสุดไว้ตัวเดียว ไม่ต่อคิวซ้อนให้ค้างคูลดาวน์วนลูป
  tr.targetName = desiredName;

  if (tr.inFlight || tr.timestamps.length >= 2) {
    scheduleNextRenameFlush(channel, tr);
    const waitMs = tr.timestamps.length >= 2
      ? Math.max(60000, tr.timestamps[0] + RENAME_WINDOW_MS - Date.now())
      : 60000;
    return { status: 'ratelimit', waitMin: Math.max(1, Math.ceil(waitMs / 60000)) };
  }

  tr.inFlight = true;
  tr.timestamps.push(Date.now());
  const renamePromise = channel
    .setName(desiredName)
    .then(() => {
      if (tr.targetName === desiredName) tr.targetName = null;
      return 'ok';
    })
    .catch(() => 'err')
    .finally(() => {
      tr.inFlight = false;
      if (tr.targetName && channel.name !== tr.targetName) {
        scheduleNextRenameFlush(channel, tr);
      }
    });

  const res = await Promise.race([
    renamePromise,
    new Promise((resolve) => setTimeout(() => resolve('ratelimit'), 4000)),
  ]);

  if (res === 'ratelimit') {
    // ถ้า Discord หน่วงจากคูลดาวน์รอบก่อน บันทึกให้ครบ 2 เพื่อกันยิงซ้ำซ้อน
    while (tr.timestamps.length < 2) tr.timestamps.push(Date.now());
    return { status: 'ratelimit', waitMin: 10 };
  }
  return { status: res, waitMin: 0 };
}

async function applyShopStatus(guild, gState, statusKey, explicitChannel = null, pingEveryone = true) {
  const cfg = loadConfig();
  const validKey = cfg.shopStatus?.[statusKey] ? statusKey : 'open';
  const stCfg = cfg.shopStatus[validKey];

  const statusCh = await ensureShopStatusChannel(guild, gState, explicitChannel);
  const payload = buildShopStatusPayload(guild, validKey, pingEveryone);

  // ลบการ์ดสถานะเดิมของบอทแล้วส่งใหม่ (เพื่อให้ @everyone เด้งแจ้งเตือนจริงทุกครั้ง และห้องยังสะอาดเหลือแค่ 1 การ์ด)
  let existingMsg = null;
  if (gState.shop.messageId) {
    existingMsg = await statusCh.messages.fetch(gState.shop.messageId).catch(() => null);
  }
  if (!existingMsg) {
    const recent = await statusCh.messages.fetch({ limit: 15 }).catch(() => null);
    if (recent) {
      existingMsg = recent.find((m) => m.author.id === client.user.id && m.embeds.length > 0) || null;
    }
  }

  if (existingMsg) {
    await existingMsg.delete().catch(() => {});
  }
  const sent = await statusCh.send(payload);
  gState.shop.messageId = sent.id;

  gState.shop.status = validKey;
  gState.shop.channelId = statusCh.id;
  saveState(state);

  // เปลี่ยนชื่อห้องแบบกันคิวซ้อน (เก็บเฉพาะสถานะล่าสุดตัวเดียว ไม่สะสมคิวคูลดาวน์)
  const renameRes = await executeSmartRename(statusCh, stCfg.channelName);

  return { statusCh, stCfg, validKey, renameStatus: renameRes.status, renameWaitMin: renameRes.waitMin };
}

// ============================================================
//  3) WELCOME CARD BUILDER (สไตล์การ์ดต้อนรับคลีน + ไอคอนร้าน + welcome-join.gif)
// ============================================================
function buildWelcomePayload(member, gState) {
  const cfg = loadConfig();
  const w = cfg.welcome || {};
  const guild = member.guild;
  const files = [];

  const readLine = gState.welcome?.readChannelId ? `\n${renderText('{EMO:bz_book:📖}', guild)} ‧ อ่านก่อน 〃 <#${gState.welcome.readChannelId}>` : '';
  const autoRoleCh = findChannelByHints(guild, ['𝑅𝑜𝑙𝑒', '𝑟𝑜𝑙𝑒', 'role', 'รับยศ']);
  const roleChId = (gState.welcome?.roleChannelId && guild.channels.cache.has(gState.welcome.roleChannelId))
    ? gState.welcome.roleChannelId
    : autoRoleCh?.id || null;
  const roleMention = roleChId ? `<#${roleChId}>` : '#Role';

  const desc = renderText(w.description || 'ยินดีต้อนรับคุณ 〃 {USER}', guild)
    .replaceAll('{USER}', `<@${member.id}>`)
    .replaceAll('{SHOP}', cfg.shopName)
    .replaceAll('{ROLES}', roleMention)
    .replaceAll('{READ_LINE}', readLine)
    .replaceAll('{COUNT}', String(guild.memberCount || 0));

  const embed = new EmbedBuilder()
    .setColor(cfg.accentColor || '#E10600')
    .setAuthor({
      name: cfg.shopName,
      iconURL: guild.iconURL({ size: 128 }) || undefined,
    })
    .setDescription(desc)
    .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
    .setFooter({ text: w.footer || 'BINLAZOEEMPIRE ✦ ALL PLAYER IS KING WEAPON' })
    .setTimestamp();

  const wBanner = resolveAsset(cfg.welcomeBannerPath);
  if (wBanner) {
    const name = path.basename(wBanner);
    files.push(new AttachmentBuilder(wBanner, { name }));
    embed.setImage(`attachment://${name}`);
  }

  return { embeds: [embed], files };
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

// ============================================================
//  SLASH COMMANDS (Ticket + Welcome + Role)
// ============================================================
const commands = [
  new SlashCommandBuilder()
    .setName('ticket-setup')
    .setDescription('ตั้งค่าหมวด Ticket, ห้อง Log และยศแอดมินสำหรับเซิร์ฟเวอร์นี้')
    .addChannelOption((opt) =>
      opt.setName('category').setDescription('หมวดสำหรับสร้างห้อง Ticket (ไม่เลือก = สร้างใหม่ให้เอง)').addChannelTypes(ChannelType.GuildCategory).setRequired(false)
    )
    .addChannelOption((opt) =>
      opt.setName('log_channel').setDescription('ห้องสำหรับเก็บประวัติ Transcript').addChannelTypes(ChannelType.GuildText).setRequired(false)
    )
    .addRoleOption((opt) => opt.setName('staff_role').setDescription('ยศแอดมินหลักที่เห็นและรับเรื่อง Ticket ได้').setRequired(false))
    .addRoleOption((opt) => opt.setName('staff_role_2').setDescription('ยศแอดมินเสริม (ไม่บังคับ)').setRequired(false))
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  new SlashCommandBuilder()
    .setName('ticket-panel')
    .setDescription('ส่งหน้า Panel เปิด Ticket แบบมินิมอลลงห้องนี้')
    .addStringOption((opt) =>
      opt
        .setName('image')
        .setDescription('เลือกรูปที่จะโชว์บนกล่อง (ค่าเริ่มต้น = แบนเนอร์ขยับได้)')
        .addChoices(
          { name: 'แบนเนอร์ GIF ขยับได้ (ticket.gif)', value: 'gif' },
          { name: 'รูปมาสคอต (BLZ-mascot.png)', value: 'mascot' }
        )
        .setRequired(false)
    )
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
    .setDescription('ปิดห้อง Ticket นี้ (เฉพาะแอดมิน)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

  new SlashCommandBuilder()
    .setName('welcome-setup')
    .setDescription('ตั้งค่าห้องต้อนรับสมาชิกใหม่ (Welcome)')
    .addChannelOption((opt) =>
      opt.setName('channel').setDescription('ห้องสำหรับส่งการ์ดต้อนรับสมาชิกใหม่').addChannelTypes(ChannelType.GuildText).setRequired(true)
    )
    .addChannelOption((opt) =>
      opt.setName('read_channel').setDescription('ห้องอ่านก่อน / กฎร้าน (เอาไว้แท็กในการ์ดต้อนรับ)').addChannelTypes(ChannelType.GuildText).setRequired(false)
    )
    .addChannelOption((opt) =>
      opt.setName('role_channel').setDescription('ห้องรับยศ (เอาไว้แท็กในการ์ดต้อนรับ)').addChannelTypes(ChannelType.GuildText).setRequired(false)
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  new SlashCommandBuilder()
    .setName('welcome-test')
    .setDescription('ทดสอบส่งการ์ดต้อนรับสมาชิกใหม่ลงห้องที่ตั้งไว้')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  new SlashCommandBuilder()
    .setName('role-panel')
    .setDescription('ส่งกล่องปุ่มกดรับยศลงห้องนี้ (เช่น ยศ Member)')
    .addRoleOption((opt) => opt.setName('role').setDescription('ยศที่จะแจกเมื่อกดปุ่ม').setRequired(true))
    .addStringOption((opt) => opt.setName('title').setDescription('หัวข้อกล่อง (ไม่ใส่ = ใช้ค่าเริ่มต้น)').setRequired(false))
    .addStringOption((opt) => opt.setName('button_label').setDescription('ข้อความบนปุ่ม (ไม่ใส่ = ใช้ค่าเริ่มต้น)').setRequired(false))
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  new SlashCommandBuilder()
    .setName('shop-setup')
    .setDescription('สร้าง/ตั้งค่าห้องแจ้งสถานะร้านเปิด-ปิด (ไม่เลือกห้อง = สร้างใหม่ด้านบน [community] ให้เลย)')
    .addChannelOption((opt) =>
      opt.setName('channel').setDescription('เลือกห้องสถานะร้านเดิม (ไม่เลือก = บอทสร้างห้องใหม่ให้เอง)').addChannelTypes(ChannelType.GuildText).setRequired(false)
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  new SlashCommandBuilder()
    .setName('shop-control')
    .setDescription('ส่งแผงปุ่มกด เปิดร้าน / ให้อาหารจระเข้ / ปิดร้าน สำหรับแอดมินลงห้องนี้')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  new SlashCommandBuilder()
    .setName('shop-status')
    .setDescription('เปลี่ยนสถานะร้านทันทีจากห้องไหนก็ได้')
    .addStringOption((opt) =>
      opt
        .setName('state')
        .setDescription('เลือกสถานะร้าน')
        .addChoices(
          { name: '🟢 เปิดร้าน', value: 'open' },
          { name: '🐊 ให้อาหารจระเข้เดี๋ยวมา', value: 'croc' },
          { name: '🔴 ปิดร้าน', value: 'closed' }
        )
        .setRequired(true)
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
];

async function syncGuildCommands(c, guildId) {
  const rest = new REST({ version: '10' }).setToken(token);
  await rest.put(Routes.applicationGuildCommands(c.user.id, guildId), {
    body: commands.map((cmd) => cmd.toJSON()),
  });
}

function createClient(withPrivileged) {
  const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages];
  if (withPrivileged) {
    intents.push(GatewayIntentBits.GuildMembers, GatewayIntentBits.MessageContent);
  }
  return new Client({ intents });
}

let client = createClient(true);

function attachHandlers(c) {
  c.once('clientReady', async () => {
    console.log(`✅ ออนไลน์แล้ว: ${c.user.tag} (อยู่ใน ${c.guilds.cache.size} เซิร์ฟเวอร์)`);
    for (const [gid, g] of c.guilds.cache) {
      try {
        await syncGuildCommands(c, gid);
        console.log(`✅ ลงทะเบียนคำสั่งครบ (Ticket + Welcome + Role + Shop Status) ในเซิร์ฟ: ${g.name}`);
      } catch (err) {
        console.error(`⚠️ ลงทะเบียนคำสั่งใน ${g.name} ไม่สำเร็จ:`, err.message);
      }
    }
  });

  c.on('guildCreate', async (guild) => {
    try {
      await syncGuildCommands(c, guild.id);
      console.log(`🆕 เข้าเซิร์ฟใหม่และลงทะเบียนคำสั่งแล้ว: ${guild.name}`);
    } catch (err) {
      console.error(`⚠️ sync guildCreate ล้มเหลว:`, err.message);
    }
  });

  // ต้อนรับสมาชิกใหม่ (หาห้อง welcome อัตโนมัติแม้หลัง Deploy ใหม่)
  c.on('guildMemberAdd', async (member) => {
    try {
      const gState = getGuildState(state, member.guild.id);
      const ch = getEffectiveWelcomeChannel(member.guild, gState);
      if (!ch) return;
      await ch.send(buildWelcomePayload(member, gState));
    } catch (err) {
      console.error('⚠️ ส่งข้อความต้อนรับไม่สำเร็จ:', err.message);
    }
  });

  c.on('interactionCreate', handleInteraction);
  c.on('error', (err) => console.error('⚠️ Client error:', err.message));
}

async function ensureTicketCategory(guild, gState, cfg) {
  if (gState.categoryId && guild.channels.cache.has(gState.categoryId)) {
    return gState.categoryId;
  }
  const targetName = cfg.defaultTicketCategoryName || '[𝑡𝑖𝑐𝑘𝑒𝑡𝑠]';
  // ใช้เฉพาะหมวดใหม่ [𝑡𝑖𝑐𝑘𝑒𝑡𝑠] (ไม่ดึงหมวดเก่า ˚ ⊹ . #tickets . ° ✦ มาปน)
  const existing = guild.channels.cache.find(
    (ch) => ch.type === ChannelType.GuildCategory && ch.name === targetName
  );
  if (existing) {
    gState.categoryId = existing.id;
    saveState(state);
    return existing.id;
  }
  const created = await guild.channels.create({
    name: targetName,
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

        return interaction.editReply({
          content: [
            '✅ **ตั้งค่า Ticket เรียบร้อย!**',
            `• หมวดเก็บ Ticket: <#${gState.categoryId}>`,
            `• ห้อง Log: ${gState.logChannelId ? `<#${gState.logChannelId}>` : 'ยังไม่ได้ตั้ง'}`,
            `• ยศแอดมิน: ${gState.staffRoleIds.length ? gState.staffRoleIds.map((id) => `<@&${id}>`).join(', ') : 'Administrator'}`,
            '',
            '👉 พิมพ์ **`/ticket-panel`** ในห้อง Ticket เพื่อวางปุ่มได้เลยครับ!',
          ].join('\n'),
        });
      }

      if (interaction.commandName === 'ticket-panel') {
        if (!isStaff(interaction.member, gState)) {
          return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้นครับ', flags: MessageFlags.Ephemeral });
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const imgChoice = interaction.options.getString('image') || 'gif';
        await interaction.channel.send(buildTicketPanelPayload(interaction.guild, imgChoice));
        return interaction.editReply({ content: '✅ ส่งหน้า Panel เปิด Ticket ลงห้องนี้เรียบร้อยแล้วครับ!' });
      }

      if (interaction.commandName === 'welcome-setup') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const wCh = interaction.options.getChannel('channel', true);
        const readCh = interaction.options.getChannel('read_channel');
        const roleCh = interaction.options.getChannel('role_channel');

        gState.welcome = {
          channelId: wCh.id,
          readChannelId: readCh?.id || null,
          roleChannelId: roleCh?.id || null,
        };
        saveState(state);

        return interaction.editReply({
          content: [
            '✅ **ตั้งค่าระบบต้อนรับ (Welcome) เรียบร้อย!**',
            `• ห้องต้อนรับ: <#${wCh.id}>`,
            `• ห้องอ่านก่อน: ${readCh ? `<#${readCh.id}>` : '-'}`,
            `• ห้องรับยศ: ${roleCh ? `<#${roleCh.id}>` : '-'}`,
            '',
            '👉 ลองพิมพ์ **`/welcome-test`** เพื่อดูตัวอย่างการ์ดต้อนรับได้เลยครับ!',
          ].join('\n'),
        });
      }

      if (interaction.commandName === 'welcome-test') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const targetCh = getEffectiveWelcomeChannel(interaction.guild, gState) || interaction.channel;
        await targetCh.send(buildWelcomePayload(interaction.member, gState));
        return interaction.editReply({ content: `✅ ส่งการ์ดต้อนรับตัวอย่างไปที่ <#${targetCh.id}> เรียบร้อยครับ!` });
      }

      if (interaction.commandName === 'role-panel') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const role = interaction.options.getRole('role', true);
        const title = interaction.options.getString('title');
        const btnLabel = interaction.options.getString('button_label');

        if (role.managed || role.id === interaction.guild.id) {
          return interaction.editReply({ content: '❌ ไม่สามารถใช้ยศ @everyone หรือยศของบอทได้ครับ' });
        }
        await interaction.channel.send(buildRolePanelPayload(interaction.guild, role, title, btnLabel));
        return interaction.editReply({
          content: `✅ ส่งกล่องปุ่มรับยศ <@&${role.id}> เรียบร้อยครับ!\n*(อย่าลืมเช็กว่ายศของบอทอยู่สูงกว่ายศนี้ใน Server Settings → Roles นะครับ)*`,
        });
      }

      if (interaction.commandName === 'shop-setup') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const chosenCh = interaction.options.getChannel('channel');
        const currentKey = gState.shop?.status || 'open';
        const { statusCh, stCfg } = await applyShopStatus(interaction.guild, gState, currentKey, chosenCh, false);
        const ctrlCh = await upsertShopControlPanel(interaction.guild, gState, currentKey, statusCh.id);
        return interaction.editReply({
          content: [
            '✅ **สร้างระบบแจ้งสถานะร้าน + ห้องควบคุมใน Staff Only เรียบร้อยแล้วครับ!**',
            `• ห้องแสดงสถานะ (ฝั่งลูกค้า): <#${statusCh.id}>`,
            `• ห้องควบคุมเปิด/ปิด (Staff Only): <#${ctrlCh.id}>`,
            `• สถานะเริ่มต้น: ${stCfg.emojiFallback || ''} **${stCfg.label}**`,
            '',
            `👉 เข้าห้อง <#${ctrlCh.id}> แล้วกดปุ่มสลับสถานะได้ทันทีจากทั้งคอมและมือถือครับ!`,
          ].join('\n'),
        });
      }

      if (interaction.commandName === 'shop-control') {
        if (!isStaff(interaction.member, gState)) {
          return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้นครับ', flags: MessageFlags.Ephemeral });
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const statusCh = getEffectiveStatusChannel(interaction.guild, gState);
        const currentKey = gState.shop?.status || 'open';
        const ctrlCh = await upsertShopControlPanel(interaction.guild, gState, currentKey, statusCh?.id || null);
        return interaction.editReply({
          content: `✅ สร้าง/อัปเดตแผงปุ่มควบคุมสถานะร้านใน <#${ctrlCh.id}> เรียบร้อยแล้วครับ!`,
        });
      }

      if (interaction.commandName === 'shop-status') {
        if (!isStaff(interaction.member, gState)) {
          return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้นครับ', flags: MessageFlags.Ephemeral });
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const stateKey = interaction.options.getString('state', true);
        const { statusCh, stCfg, renameStatus, renameWaitMin } = await applyShopStatus(interaction.guild, gState, stateKey);
        if (getEffectiveControlChannel(interaction.guild, gState)) {
          await upsertShopControlPanel(interaction.guild, gState, stateKey, statusCh.id).catch(() => {});
        }
        const rlNote = renameStatus === 'ratelimit'
          ? `\n*(การ์ด + @everyone ส่งแล้วทันที — ชื่อห้องจะเปลี่ยนเป็นสถานะล่าสุดให้อัตโนมัติในอีก ~${renameWaitMin} นาทีครับ)*`
          : '';
        return interaction.editReply({
          content: `✅ อัปเดตสถานะร้านเป็น **${stCfg.emojiFallback || ''} ${stCfg.label}** ใน <#${statusCh.id}> เรียบร้อยครับ!${rlNote}`,
        });
      }

      if (interaction.commandName === 'ticket-add') {
        if (!isStaff(interaction.member, gState)) {
          return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้นครับ', flags: MessageFlags.Ephemeral });
        }
        const rec = resolveTicketRecord(interaction.channel, gState);
        if (!rec) return interaction.reply({ content: '❌ ใช้คำสั่งนี้ได้เฉพาะในห้อง Ticket เท่านั้นครับ', flags: MessageFlags.Ephemeral });
        const target = interaction.options.getUser('user', true);
        await interaction.channel.permissionOverwrites.edit(target.id, {
          ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true,
        });
        return interaction.reply({ content: `✅ เพิ่ม <@${target.id}> เข้าห้อง Ticket เรียบร้อยครับ` });
      }

      if (interaction.commandName === 'ticket-remove') {
        if (!isStaff(interaction.member, gState)) {
          return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้นครับ', flags: MessageFlags.Ephemeral });
        }
        const rec = resolveTicketRecord(interaction.channel, gState);
        if (!rec) return interaction.reply({ content: '❌ ใช้คำสั่งนี้ได้เฉพาะในห้อง Ticket เท่านั้นครับ', flags: MessageFlags.Ephemeral });
        const target = interaction.options.getUser('user', true);
        await interaction.channel.permissionOverwrites.delete(target.id).catch(() => {});
        return interaction.reply({ content: `✅ นำ <@${target.id}> ออกจากห้อง Ticket เรียบร้อยครับ` });
      }

      if (interaction.commandName === 'ticket-close') {
        if (!isStaff(interaction.member, gState)) {
          return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้นที่ปิด Ticket ได้ครับ', flags: MessageFlags.Ephemeral });
        }
        const rec = resolveTicketRecord(interaction.channel, gState);
        if (!rec) return interaction.reply({ content: '❌ ใช้คำสั่งนี้ได้เฉพาะในห้อง Ticket เท่านั้นครับ', flags: MessageFlags.Ephemeral });
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('ticket_close_confirm').setLabel('ยืนยันปิด Ticket').setEmoji('✅').setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId('ticket_close_cancel').setLabel('ยกเลิก').setEmoji('❌').setStyle(ButtonStyle.Secondary)
        );
        return interaction.reply({ content: '⚠️ ต้องการปิด Ticket นี้ใช่ไหมครับ?', components: [row], flags: MessageFlags.Ephemeral });
      }
    }

    // ---------- Buttons ----------
    if (!interaction.isButton()) return;
    const id = interaction.customId;

    // 0) ปุ่มกดควบคุมสถานะร้าน (เปิดร้าน / ให้อาหารจระเข้ / ปิดร้าน)
    if (id.startsWith('shop_set:')) {
      if (!isStaff(interaction.member, gState)) {
        return interaction.reply({ content: '❌ ปุ่มนี้สำหรับแอดมินเท่านั้นครับ', flags: MessageFlags.Ephemeral });
      }
      const statusKey = id.split(':')[1];
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const { statusCh, stCfg, validKey, renameStatus, renameWaitMin } = await applyShopStatus(interaction.guild, gState, statusKey);
      await interaction.message
        .edit(buildShopControlPayload(interaction.guild, validKey, statusCh.id))
        .catch(() => {});
      const rlNote = renameStatus === 'ratelimit'
        ? `\n*(การ์ด + @everyone ส่งแล้วทันที — ชื่อห้องจะเปลี่ยนเป็นสถานะล่าสุดให้อัตโนมัติในอีก ~${renameWaitMin} นาทีครับ)*`
        : '';
      return interaction.editReply({
        content: `✅ เปลี่ยนสถานะร้านเป็น **${stCfg.emojiFallback || ''} ${stCfg.label}** ใน <#${statusCh.id}> เรียบร้อยแล้วครับ!${rlNote}`,
      });
    }

    // A) ปุ่มกดรับยศ (Role Claim)
    if (id.startsWith('role_claim:')) {
      const roleId = id.split(':')[1];
      const role = interaction.guild.roles.cache.get(roleId);
      if (!role) {
        return interaction.reply({ content: '❌ ไม่พบยศนี้ในเซิร์ฟเวอร์แล้วครับ กรุณาแจ้งแอดมิน', flags: MessageFlags.Ephemeral });
      }
      if (interaction.member.roles.cache.has(roleId)) {
        return interaction.reply({ content: `✅ คุณมียศ <@&${roleId}> อยู่แล้วครับ`, flags: MessageFlags.Ephemeral });
      }
      try {
        await interaction.member.roles.add(roleId);
        return interaction.reply({
          content: `🎉 รับยศ <@&${roleId}> เรียบร้อยแล้วครับ! ห้องทั้งหมดของร้านปลดล็อกแล้ว`,
          flags: MessageFlags.Ephemeral,
        });
      } catch (e) {
        return interaction.reply({
          content: '⚠️ บอทใส่ยศไม่ได้ (กรุณาให้แอดมินลากยศของบอทขึ้นให้อยู่สูงกว่ายศนี้ใน Server Settings → Roles)',
          flags: MessageFlags.Ephemeral,
        });
      }
    }

    // B) เปิด Ticket ใหม่
    if (id.startsWith('ticket_open:')) {
      const typeKey = id.split(':')[1];
      const typeInfo = cfg.types[typeKey] || Object.values(cfg.types)[0];

      const existingEntry = Object.entries(gState.tickets).find(
        ([chId, info]) => info.userId === interaction.user.id && !info.closed && interaction.guild.channels.cache.has(chId)
      );
      const existingLiveCh = !existingEntry
        ? interaction.guild.channels.cache.find(
            (ch) =>
              ch.type === ChannelType.GuildText &&
              ch.name.startsWith('ticket-') &&
              !ch.name.endsWith('✅') &&
              (ch.topic || '').includes(`(${interaction.user.id})`)
          )
        : null;
      const openTicketChId = existingEntry?.[0] || existingLiveCh?.id;
      if (openTicketChId) {
        return interaction.reply({
          content: `⚠️ คุณมี Ticket เปิดอยู่แล้วที่ <#${openTicketChId}> ครับ กรุณาใช้งานห้องเดิมก่อนนะ`,
          flags: MessageFlags.Ephemeral,
        });
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const categoryId = await ensureTicketCategory(interaction.guild, gState, cfg);

      const baseSlug = makeTicketChannelSlug(interaction.member, interaction.user);
      const existingNames = new Set(interaction.guild.channels.cache.map((c) => c.name));
      let chName = `ticket-${baseSlug}`;
      let suffix = 2;
      while (existingNames.has(chName) || existingNames.has(`${chName}✅`)) {
        chName = `ticket-${baseSlug}-${suffix}`;
        suffix++;
      }
      const nextNum = Number(gState.lastNumber || 0) + 1;
      const padded = String(nextNum).padStart(4, '0');

      const overwrites = [
        { id: interaction.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        {
          id: interaction.user.id,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks],
        },
        {
          id: client.user.id,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles],
        },
      ];
      const staffIds = getEffectiveStaffRoleIds(interaction.guild, gState);
      for (const rid of staffIds) {
        if (interaction.guild.roles.cache.has(rid)) {
          overwrites.push({
            id: rid,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ManageMessages],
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

      const staffPing = staffIds
        .filter((rid) => interaction.guild.roles.cache.has(rid))
        .map((rid) => `<@&${rid}>`)
        .join(' ');

      const shopNote = cfg.shopStatus?.[gState.shop?.status]?.ticketNote || '';
      const welcomeEmbed = new EmbedBuilder()
        .setColor(cfg.accentColor || '#E10600')
        .setTitle(renderText(typeInfo.title, interaction.guild))
        .setDescription(`สวัสดี <@${interaction.user.id}>\n\n${renderText(typeInfo.guide, interaction.guild)}${shopNote ? `\n${shopNote}` : ''}`)
        .setFooter({ text: cfg.brandFooter || 'BINLAZOEEMPIRE ✦ ALL PLAYER IS KING WEAPON' });

      await ticketCh.send({
        content: `<@${interaction.user.id}> ${staffPing}`.trim(),
        embeds: [welcomeEmbed],
        components: [buildTicketActionRow(interaction.guild, null)],
      });

      return interaction.editReply({ content: `✅ เปิดห้อง Ticket เรียบร้อยแล้วครับ → <#${ticketCh.id}>` });
    }

    // C) แอดมินกดรับเรื่อง
    if (id === 'ticket_claim') {
      if (!isStaff(interaction.member, gState)) {
        return interaction.reply({ content: '❌ ปุ่มนี้สำหรับแอดมินเท่านั้นครับ', flags: MessageFlags.Ephemeral });
      }
      const rec = resolveTicketRecord(interaction.channel, gState);
      if (!rec) return interaction.reply({ content: '❌ ไม่พบข้อมูล Ticket นี้', flags: MessageFlags.Ephemeral });

      rec.claimedBy = interaction.user.id;
      saveState(state);

      await interaction.update({
        components: [buildTicketActionRow(interaction.guild, interaction.member.displayName)],
      });
      return interaction.channel.send({ content: `${renderText('{EMO:blz_h_ready:🙋}', interaction.guild)} แอดมิน <@${interaction.user.id}> รับเรื่องแล้วครับ` });
    }

    // D) ปิด Ticket (เฉพาะแอดมินเท่านั้น ป้องกันลูกค้ากดปิด-เปิดสแปม)
    if (id === 'ticket_close_ask') {
      if (!isStaff(interaction.member, gState)) {
        return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้นที่ปิด Ticket ได้ครับ', flags: MessageFlags.Ephemeral });
      }
      const rec = resolveTicketRecord(interaction.channel, gState);
      if (!rec) return interaction.reply({ content: '❌ ไม่พบข้อมูล Ticket นี้', flags: MessageFlags.Ephemeral });
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ticket_close_confirm').setLabel('ยืนยันปิด Ticket').setEmoji('✅').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('ticket_close_cancel').setLabel('ยกเลิก').setEmoji('❌').setStyle(ButtonStyle.Secondary)
      );
      return interaction.reply({ content: '⚠️ ต้องการปิด Ticket นี้ใช่ไหมครับ?', components: [row], flags: MessageFlags.Ephemeral });
    }

    if (id === 'ticket_close_cancel') {
      if (!isStaff(interaction.member, gState)) {
        return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้นครับ', flags: MessageFlags.Ephemeral });
      }
      return interaction.update({ content: 'ยกเลิกแล้วครับ', components: [] }).catch(() => interaction.message.delete().catch(() => {}));
    }

    if (id === 'ticket_close_confirm') {
      if (!isStaff(interaction.member, gState)) {
        return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้นที่ปิด Ticket ได้ครับ', flags: MessageFlags.Ephemeral });
      }
      const rec = resolveTicketRecord(interaction.channel, gState);
      if (!rec) return interaction.reply({ content: '❌ ไม่พบข้อมูล Ticket นี้', flags: MessageFlags.Ephemeral });

      await interaction.update({ content: '🔒 กำลังปิด Ticket และบันทึก Log...', components: [] }).catch(() => interaction.deferUpdate().catch(() => {}));

      rec.closed = true;
      rec.closedBy = interaction.user.id;
      rec.closedAt = new Date().toISOString();
      saveState(state);

      if (rec.userId && rec.userId !== '0') {
        await interaction.channel.permissionOverwrites.edit(rec.userId, { ViewChannel: false, SendMessages: false }).catch(() => {});
      }
      if (!interaction.channel.name.endsWith('✅')) {
        await interaction.channel.setName(`${interaction.channel.name}✅`).catch(() => {});
      }

      const logCh = getEffectiveLogChannel(interaction.guild, gState);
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

    if (id === 'ticket_reopen') {
      if (!isStaff(interaction.member, gState)) {
        return interaction.reply({ content: '❌ เฉพาะแอดมินเท่านั้นครับ', flags: MessageFlags.Ephemeral });
      }
      const rec = resolveTicketRecord(interaction.channel, gState);
      if (!rec) return interaction.reply({ content: '❌ ไม่พบข้อมูล Ticket นี้', flags: MessageFlags.Ephemeral });

      rec.closed = false;
      saveState(state);

      if (rec.userId && rec.userId !== '0') {
        await interaction.channel.permissionOverwrites
          .edit(rec.userId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true })
          .catch(() => {});
      }
      if (interaction.channel.name.endsWith('✅')) {
        await interaction.channel.setName(interaction.channel.name.replace(/✅$/, '')).catch(() => {});
      }
      await interaction.message.delete().catch(() => {});
      return interaction.channel.send({ content: `🔓 แอดมิน <@${interaction.user.id}> เปิด Ticket นี้ใหม่อีกครั้งแล้วครับ <@${rec.userId}>` });
    }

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
      console.warn('⚠️ ยังไม่ได้เปิด Server Members Intent / Message Content Intent ใน Developer Portal — กำลังเข้าโหมดพื้นฐานแทน...');
      console.warn('💡 เปิดทั้ง 2 ตัวที่ discord.com/developers/applications -> Bot เพื่อใช้งานระบบต้อนรับและ Transcript ครบ 100%');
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
