require('dotenv').config();
const fs = require('fs');
const path = require('path');
const {
  Client, GatewayIntentBits, PermissionFlagsBits, SlashCommandBuilder,
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ChannelType, MessageFlags, Events,
} = require('discord.js');

// التوكن: من متغيرات الاستضافة (TOKEN) أو من ملف config.json
let TOKEN = process.env.TOKEN;
if (!TOKEN) {
  try { TOKEN = require('./config.json').token; } catch { /* ما في ملف */ }
}
if (!TOKEN || TOKEN.includes('الصق')) {
  console.error('❌ ما لقيت التوكن. حطه في config.json أو في متغير TOKEN بالاستضافة.');
  process.exit(1);
}
const NICK = '{BLACKLIST}';
const EPHEMERAL = MessageFlags.Ephemeral;

// ───────────── التخزين (ملف JSON) ─────────────
const DB_FILE = path.join(__dirname, 'data', 'blacklist.json');
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = fs.existsSync(DB_FILE) ? JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) : {};
const save = () => fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
const g = (id) =>
  (db[id] ??= { roleId: null, appealsId: null, logId: null, staffId: null, locked: false, panelId: null, users: {} });

// ───────────── الأوامر ─────────────
const commands = [
  new SlashCommandBuilder()
    .setName('blacklist')
    .setDescription('نظام البلاك ليست')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addSubcommand((s) =>
      s.setName('setup').setDescription('تحديد رتبة البلاك ليست وروم الاستئناف')
        .addRoleOption((o) => o.setName('role').setDescription('رتبة البلاك ليست').setRequired(true))
        .addChannelOption((o) =>
          o.setName('channel').setDescription('الروم اللي يشوفه المبلّك (روم الاستئناف)')
            .addChannelTypes(ChannelType.GuildText).setRequired(true))
        .addChannelOption((o) =>
          o.setName('log').setDescription('روم اللوق (اختياري)').addChannelTypes(ChannelType.GuildText))
        .addRoleOption((o) => o.setName('staff').setDescription('رتبة الإدارة اللي تنمنشن بالتذكرة (اختياري)')))
    .addSubcommand((s) =>
      s.setName('add').setDescription('إضافة عضو للبلاك ليست')
        .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('السبب').setRequired(true)))
    .addSubcommand((s) => s.setName('list').setDescription('عرض قائمة الأعضاء في البلاك ليست')),
  new SlashCommandBuilder()
    .setName('unblacklist')
    .setDescription('إزالة عضو من البلاك ليست')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('السبب').setRequired(true)),
];

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
});

const NOT_SETUP = '⚠️ النظام مو معدّ. شغّل `/blacklist setup` وحدد الرتبة والروم أول.';

// ───────────── دوال مساعدة ─────────────
async function log(guild, embed) {
  const id = g(guild.id).logId;
  if (!id) return;
  const ch = await guild.channels.fetch(id).catch(() => null);
  ch?.send({ embeds: [embed] }).catch(() => {});
}

async function getRole(guild) {
  const id = g(guild.id).roleId;
  return id ? guild.roles.fetch(id).catch(() => null) : null;
}

// قفل الروم على رول البلاك ليست (يشوف روم الاستئناف فقط)
async function lockChannel(channel, role, appealsId) {
  if (!channel?.permissionOverwrites) return;
  const isAppeals = channel.id === appealsId;
  await channel.permissionOverwrites.edit(
    role,
    isAppeals
      ? { ViewChannel: true, ReadMessageHistory: true, SendMessages: false, SendMessagesInThreads: true }
      : { ViewChannel: false },
  ).catch((e) => console.warn(`تعذر قفل ${channel.name}:`, e.message));
}

async function lockAll(guild, role) {
  const data = g(guild.id);
  const channels = await guild.channels.fetch();
  for (const ch of channels.values()) await lockChannel(ch, role, data.appealsId);
  data.locked = true;
  save();
}

// لوحة زر فتح التذكرة في روم الاستئناف
async function ensurePanel(guild) {
  const data = g(guild.id);
  if (!data.appealsId) return;
  const ch = await guild.channels.fetch(data.appealsId).catch(() => null);
  if (!ch?.isTextBased()) return;
  if (data.panelId && (await ch.messages.fetch(data.panelId).catch(() => null))) return;
  const msg = await ch.send({
    embeds: [new EmbedBuilder().setColor(0x2b2d31).setTitle('📩 طلب رفع البلاك ليست')
      .setDescription('اضغط الزر لفتح تذكرة واكتب سبب طلبك لرفع البلاك ليست.')],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('open_appeal').setLabel('فتح تذكرة').setStyle(ButtonStyle.Primary))],
  });
  data.panelId = msg.id;
  save();
}

async function setupGuild(guild) {
  await guild.commands.set(commands.map((c) => c.toJSON()));
  const data = g(guild.id);
  const role = await getRole(guild);
  if (!role) return;
  if (!data.locked) await lockAll(guild, role);
  await ensurePanel(guild);
}

// تطبيق البلاك ليست: يشيل كل الرتب (عدا رتب البوتات/البوست) + يحط رول البلاك + يغير الاسم
async function applyBlacklist(member, role) {
  const managed = member.roles.cache.filter((r) => r.managed).map((r) => r.id);
  await member.roles.set([...managed, role.id], 'Blacklist');
  await member.setNickname(NICK, 'Blacklist').catch(() => {});
}

// ───────────── /blacklist setup ─────────────
async function cmdSetup(i) {
  if (!i.memberPermissions.has(PermissionFlagsBits.Administrator)) {
    return i.reply({ content: '❌ هذا الأمر للإدارة العليا فقط (Administrator).', flags: EPHEMERAL });
  }
  await i.deferReply({ flags: EPHEMERAL });
  const { guild } = i;
  const role = i.options.getRole('role');
  const appeals = i.options.getChannel('channel');
  const logCh = i.options.getChannel('log');
  const staff = i.options.getRole('staff');
  const me = guild.members.me;

  if (role.id === guild.id || role.managed) return i.editReply('❌ اختر رتبة عادية (مو @everyone ولا رتبة بوت).');
  if (role.permissions.has(PermissionFlagsBits.Administrator)) {
    return i.editReply('❌ رتبة البلاك ليست ما لازم تكون فيها صلاحية Administrator.');
  }
  if (role.position >= me.roles.highest.position) {
    return i.editReply('❌ رتبة البوت لازم تكون **فوق** رتبة البلاك ليست. ارفع رتبة البوت من إعدادات السيرفر.');
  }

  const data = g(guild.id);
  Object.assign(data, {
    roleId: role.id,
    appealsId: appeals.id,
    logId: logCh?.id ?? null,
    staffId: staff?.id ?? null,
    locked: false,
    panelId: null,
  });
  save();

  await i.editReply('⏳ جاري قفل الرومات، انتظر شوي...');
  await lockAll(guild, role);
  await ensurePanel(guild);
  return i.editReply(
    `✅ تم الإعداد\nالرتبة: ${role}\nروم الاستئناف: ${appeals}` +
    `${logCh ? `\nاللوق: ${logCh}` : ''}${staff ? `\nرتبة الإدارة: ${staff}` : ''}`,
  );
}

// ───────────── /blacklist add ─────────────
async function cmdAdd(i) {
  await i.deferReply();
  const { guild } = i;
  const data = g(guild.id);
  const role = await getRole(guild);
  if (!role) return i.editReply(NOT_SETUP);

  const target = i.options.getMember('user');
  const reason = i.options.getString('reason');
  const me = guild.members.me;

  if (!target) return i.editReply('❌ العضو مو موجود بالسيرفر.');
  if (target.user.bot) return i.editReply('❌ ما تقدر تحط بوت بالبلاك ليست.');
  if (target.id === i.user.id) return i.editReply('❌ ما تقدر تبلك نفسك.');
  if (target.id === guild.ownerId) return i.editReply('❌ ما تقدر تبلك صاحب السيرفر.');
  if (data.users[target.id]) return i.editReply('❌ هذا العضو موجود بالفعل في البلاك ليست.');

  const isOwner = i.user.id === guild.ownerId;
  const tp = target.roles.highest.position;
  if (tp >= me.roles.highest.position || (!isOwner && tp >= i.member.roles.highest.position)) {
    return i.editReply('❌ رتبة العضو أعلى (أو تساوي) رتبتي أو رتبتك.');
  }

  const rec = {
    reason,
    by: i.user.id,
    at: Math.floor(Date.now() / 1000),
    roles: target.roles.cache.filter((r) => !r.managed && r.id !== guild.id && r.id !== role.id).map((r) => r.id),
    nick: target.nickname,
    thread: null,
  };
  data.users[target.id] = rec;
  save();

  try {
    await applyBlacklist(target, role);
  } catch (e) {
    delete data.users[target.id];
    save();
    console.error(e);
    return i.editReply('❌ ما قدرت أطبق البلاك ليست. تأكد إن رتبة البوت فوق الرتب ومعه صلاحية Manage Roles.');
  }

  target.send(`🚫 تم وضعك في البلاك ليست في **${guild.name}**\nالسبب: ${reason}\nتقدر تفتح تذكرة من روم الاستئناف.`).catch(() => {});

  const embed = new EmbedBuilder().setColor(0xed4245).setTitle('🚫 تم إضافة عضو للبلاك ليست')
    .addFields(
      { name: 'العضو', value: `${target} (${target.id})` },
      { name: 'السبب', value: reason },
      { name: 'بواسطة', value: `${i.user}` },
    ).setTimestamp();
  log(guild, embed);
  return i.editReply({ embeds: [embed] });
}

// ───────────── /unblacklist ─────────────
async function cmdRemove(i) {
  await i.deferReply();
  const { guild } = i;
  const data = g(guild.id);
  const role = await getRole(guild);
  if (!role) return i.editReply(NOT_SETUP);

  const user = i.options.getUser('user');
  const reason = i.options.getString('reason');
  const rec = data.users[user.id];
  if (!rec) return i.editReply('❌ هذا العضو مو في البلاك ليست.');

  const me = guild.members.me;
  const member = await guild.members.fetch(user.id).catch(() => null);

  if (member) {
    const restore = rec.roles.filter((id) => {
      const r = guild.roles.cache.get(id);
      return r && !r.managed && r.position < me.roles.highest.position;
    });
    const current = member.roles.cache.filter((r) => r.id !== guild.id && r.id !== role.id).map((r) => r.id);
    try {
      await member.roles.set([...new Set([...current, ...restore])], 'Unblacklist');
      await member.setNickname(rec.nick, 'Unblacklist').catch(() => {});
    } catch (e) {
      console.error(e);
      return i.editReply('❌ ما قدرت أرجع الرتب. تأكد إن رتبة البوت فوق الرتب.');
    }
    member.send(`✅ تم رفع البلاك ليست عنك في **${guild.name}**\nالسبب: ${reason}`).catch(() => {});
  }

  // إغلاق التذكرة إن وجدت
  if (rec.thread) {
    const t = await client.channels.fetch(rec.thread).catch(() => null);
    if (t) {
      await t.send('✅ تم رفع البلاك ليست، تم إغلاق التذكرة.').catch(() => {});
      await t.setLocked(true).catch(() => {});
      await t.setArchived(true).catch(() => {});
    }
  }

  delete data.users[user.id];
  save();

  const embed = new EmbedBuilder().setColor(0x57f287).setTitle('✅ تم رفع البلاك ليست')
    .addFields(
      { name: 'العضو', value: `${user} (${user.id})` },
      { name: 'السبب', value: reason },
      { name: 'بواسطة', value: `${i.user}` },
    ).setTimestamp();
  log(guild, embed);
  return i.editReply({ embeds: [embed] });
}

// ───────────── /blacklist list ─────────────
async function cmdList(i) {
  const entries = Object.entries(g(i.guild.id).users);
  if (!entries.length) return i.reply('✅ ما في أحد بالبلاك ليست.');
  let desc = entries
    .map(([id, r], n) => `**${n + 1}.** <@${id}> — ${r.reason}\n└ بواسطة <@${r.by}> • <t:${r.at}:R>`)
    .join('\n');
  if (desc.length > 4000) desc = desc.slice(0, 4000) + '\n…';
  return i.reply({
    embeds: [new EmbedBuilder().setColor(0x2b2d31).setTitle(`🚫 قائمة البلاك ليست (${entries.length})`).setDescription(desc)],
  });
}

// ───────────── زر فتح التذكرة ─────────────
async function openAppeal(i) {
  const data = g(i.guild.id);
  const rec = data.users[i.user.id];
  if (!rec) return i.reply({ content: '❌ أنت مو في البلاك ليست.', flags: EPHEMERAL });

  if (rec.thread) {
    const old = await client.channels.fetch(rec.thread).catch(() => null);
    if (old && !old.archived) return i.reply({ content: `عندك تذكرة مفتوحة: ${old}`, flags: EPHEMERAL });
  }

  const thread = await i.channel.threads.create({
    name: `appeal-${i.user.username}`.slice(0, 90),
    type: ChannelType.PrivateThread,
    invitable: false,
  });
  await thread.members.add(i.user.id);
  rec.thread = thread.id;
  save();

  await thread.send(
    `${i.user} ${data.staffId ? `<@&${data.staffId}>` : ''}\n` +
    `**سبب البلاك ليست:** ${rec.reason}\n\nاكتب هنا سبب طلبك لرفع البلاك ليست وانتظر رد الإدارة.`,
  );
  return i.reply({ content: `✅ تم فتح تذكرتك: ${thread}`, flags: EPHEMERAL });
}

// ───────────── الأحداث ─────────────
client.once(Events.ClientReady, async () => {
  console.log(`✅ شغال باسم ${client.user.tag}`);
  for (const guild of client.guilds.cache.values()) {
    await setupGuild(guild).catch((e) => console.error('setup error:', e));
  }
});

client.on(Events.GuildCreate, (guild) => setupGuild(guild).catch(console.error));

// روم جديد → يتقفل تلقائياً على رول البلاك ليست
client.on(Events.ChannelCreate, async (ch) => {
  if (!ch.guild) return;
  const role = await getRole(ch.guild);
  if (role) await lockChannel(ch, role, g(ch.guild.id).appealsId);
});

// لو طلع من السيرفر ورجع وهو بلاك ليست → ينعاد تطبيقها
client.on(Events.GuildMemberAdd, async (member) => {
  if (!g(member.guild.id).users[member.id]) return;
  const role = await getRole(member.guild);
  if (role) await applyBlacklist(member, role).catch(console.error);
});

client.on(Events.InteractionCreate, async (i) => {
  try {
    if (i.isButton() && i.customId === 'open_appeal') return await openAppeal(i);
    if (!i.isChatInputCommand()) return;

    if (!i.memberPermissions.has(PermissionFlagsBits.ManageRoles)) {
      return i.reply({ content: '❌ ما عندك صلاحية.', flags: EPHEMERAL });
    }

    if (i.commandName === 'blacklist') {
      const sub = i.options.getSubcommand();
      if (sub === 'setup') return await cmdSetup(i);
      if (sub === 'add') return await cmdAdd(i);
      return await cmdList(i);
    }
    if (i.commandName === 'unblacklist') return await cmdRemove(i);
  } catch (e) {
    console.error(e);
    const msg = { content: '❌ صار خطأ غير متوقع.', flags: EPHEMERAL };
    if (i.deferred || i.replied) i.followUp(msg).catch(() => {});
    else i.reply(msg).catch(() => {});
  }
});

client.login(TOKEN);
