require("dotenv").config();
const fs = require("fs");
const path = require("path");
const {
Client, GatewayIntentBits, SlashCommandBuilder, REST, Routes,
PermissionFlagsBits, ChannelType, EmbedBuilder, WebhookClient, ActivityType
} = require("discord.js");

const CONFIG_PATH = path.join(__dirname, "meeting-config.json");
const STATE_PATH = path.join(__dirname, "meeting-state.json");
let actionLock = false;
const cooldowns = new Map();

function readJson(file, fallback) {
if (!fs.existsSync(file)) return fallback;
const txt = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim();
return txt ? JSON.parse(txt) : fallback;
}

function loadConfig() {
const def = {
reportChannelId: "", webhookUrl: "", attendanceRoleId: "",
staffRoleIds: [], highRoleIds: [],
requiredMinutes: 15, warningsEnabled: true, cooldownSeconds: 5,
types: { staff: { label: "الإدارة العادية" }, high: { label: "الإدارة العليا" } }
};
const cfg = readJson(CONFIG_PATH, {});
return {
...def,
...cfg,
staffRoleIds: Array.isArray(cfg.staffRoleIds) ? cfg.staffRoleIds : [],
highRoleIds: Array.isArray(cfg.highRoleIds) ? cfg.highRoleIds : [],
types: {
  staff: { ...def.types.staff, ...(cfg.types?.staff || {}) },
  high: { ...def.types.high, ...(cfg.types?.high || {}) }
}
};
}

function loadState() {
const st = readJson(STATE_PATH, {});
return { activeMeeting: null, warnings: {}, ...st, warnings: st.warnings || {} };
}

function saveState(st) { fs.writeFileSync(STATE_PATH, JSON.stringify(st, null, 2), "utf8"); }
function saveConfig(cfg) { fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), "utf8"); }

function formatClock(ms) {
return new Date(ms).toLocaleTimeString("ar-JO", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function warningLabel(count) {
if (count === 1) return "تحذير أول إداري";
if (count === 2) return "تحذير ثاني إداري";
return "تحذير ثالث إداري";
}

function getAdminMentions(guild, cfg, type) {
const targetRoleIds = type === "high"
? [...cfg.highRoleIds, ...cfg.staffRoleIds]
: (cfg.staffRoleIds.length ? cfg.staffRoleIds : cfg.highRoleIds);

const ids = new Set();
for (const [, m] of guild.members.cache) {
if (m.user.bot) continue;
if (m.roles.cache.some((r) => targetRoleIds.includes(r.id))) {
  ids.add(m.id);
}
}
return [...ids];
}

function syncVoice(guild, st, now) {
const m = st.activeMeeting;
if (!m || m.guildId !== guild.id) return;
const vc = guild.channels.cache.get(m.voiceChannelId);
if (!vc || !vc.members) return;
const inside = new Set([...vc.members.values()].filter((x) => !x.user.bot).map((x) => x.id));
for (const [uid, s] of Object.entries(m.activeSessions)) {
if (!inside.has(uid)) {
  m.accumulatedMs[uid] = (m.accumulatedMs[uid] || 0) + Math.max(0, now - s.joinedAt);
  delete m.activeSessions[uid];
}
}
for (const uid of inside) {
if (!m.activeSessions[uid]) m.activeSessions[uid] = { joinedAt: now };
if (!(uid in m.accumulatedMs)) m.accumulatedMs[uid] = 0;
}
}

async function sendReport(guild, cfg, embed, contentText = "", currentChannel = null) {
const sentChannelIds = new Set();
if (currentChannel && currentChannel.isTextBased()) {
await currentChannel.send({ content: contentText || undefined, embeds: [embed] }).catch(() => null);
sentChannelIds.add(currentChannel.id);
}
if (cfg.reportChannelId && !sentChannelIds.has(cfg.reportChannelId)) {
const ch = guild.channels.cache.get(cfg.reportChannelId) || (await guild.channels.fetch(cfg.reportChannelId).catch(() => null));
if (ch && ch.isTextBased()) await ch.send({ content: contentText || undefined, embeds: [embed] }).catch(() => null);
}
if (cfg.webhookUrl) {
const hook = new WebhookClient({ url: cfg.webhookUrl });
await hook.send({ content: contentText || undefined, embeds: [embed] }).catch(() => null);
hook.destroy();
}
}

const commands = [
new SlashCommandBuilder().setName("meeting-start").setDescription("بدء اجتماع جديد وتفعيل تتبع الحضور والغياب تلقائياً")
.setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
.addChannelOption((o) => o.setName("voice").setDescription("الروم الصوتي للاجتماع").addChannelTypes(ChannelType.GuildVoice).setRequired(true))
.addStringOption((o) => o.setName("type").setDescription("نوع الاجتماع").addChoices({ name: "الإدارة العادية (Staff)", value: "staff" }, { name: "الإدارة العليا (High)", value: "high" }))
.addIntegerOption((o) => o.setName("minutes").setDescription("الحد الأدنى بالدقائق").setMinValue(1).setMaxValue(600)),
new SlashCommandBuilder().setName("meeting-end").setDescription("إنهاء الاجتماع الحالي وإصدار التقرير وتوزيع رتبة الحضور")
.setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
new SlashCommandBuilder().setName("meeting-warnings").setDescription("تفعيل أو إيقاف نظام الإنذارات التلقائية للاجتماعات")
.setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
.addBooleanOption((o) => o.setName("enabled").setDescription("true لتفعيل الإنذارات، false لإيقافها").setRequired(true))
].map((c) => c.toJSON());

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildVoiceStates] });

client.once("clientReady", async () => {
const token = process.env.TOKEN || process.env.DISCORD_TOKEN;
if (token && client.application?.id) {
await new REST({ version: "10" }).setToken(token).put(Routes.applicationCommands(client.application.id), { body: commands }).catch(console.error);
}
const st = loadState();
if (st.activeMeeting) {
const g = client.guilds.cache.get(st.activeMeeting.guildId);
if (g) { await g.members.fetch().catch(() => null); syncVoice(g, st, Date.now()); saveState(st); }
}
client.user.setPresence({
activities: [{ name: "Meeting Tracker | 24/7", type: ActivityType.Streaming, url: "https://www.twitch.tv/discord" }],
status: "online"
});
console.log(`Meeting-Bot ready as ${client.user.tag}`);
});

client.on("voiceStateUpdate", (oldS, newS) => {
if (!newS.guild) return;
const st = loadState();
if (!st.activeMeeting || st.activeMeeting.guildId !== newS.guild.id) return;
const vcId = st.activeMeeting.voiceChannelId;
if (oldS.channelId === vcId || newS.channelId === vcId) { syncVoice(newS.guild, st, Date.now()); saveState(st); }
});

client.on("interactionCreate", async (i) => {
if (!i.isChatInputCommand() || !i.guild) return;
const cfg = loadConfig();
const now = Date.now();
const exp = cooldowns.get(i.user.id) || 0;
if (now < exp) return i.reply({ content: `انتظر ${Math.ceil((exp - now) / 1000)} ثانية قبل إعادة استخدام الأوامر.`, ephemeral: true });
cooldowns.set(i.user.id, now + Math.max(1, Number(cfg.cooldownSeconds) || 5) * 1000);
if (actionLock) return i.reply({ content: "يتم معالجة اجتماع حالياً، حاول بعد قليل.", ephemeral: true });

actionLock = true;
try {
const st = loadState();
if (i.commandName === "meeting-start") {
  if (st.activeMeeting) return i.reply({ content: `يوجد اجتماع نشط بالفعل في <#${st.activeMeeting.voiceChannelId}>.`, ephemeral: true });
  const vc = i.options.getChannel("voice", true);
  const t = i.options.getString("type") || "high";
  const reqMin = i.options.getInteger("minutes") || Number(cfg.requiredMinutes) || 15;
  await i.guild.members.fetch().catch(() => null);

  const adminIds = getAdminMentions(i.guild, cfg, t);
  const acc = {}, act = {};
  for (const uid of adminIds) acc[uid] = 0;
  for (const [, m] of vc.members) {
    if (!m.user.bot) {
      if (!(m.id in acc)) acc[m.id] = 0;
      act[m.id] = { joinedAt: now };
    }
  }

  st.activeMeeting = {
    guildId: i.guild.id, voiceChannelId: vc.id, type: t,
    requiredMinutes: reqMin, startedAt: now, adminIds,
    accumulatedMs: acc, activeSessions: act
  };
  saveState(st);

  const meta = cfg.types[t] || cfg.types.high;
  const mentionsText = adminIds.length ? adminIds.map((id) => `<@${id}>`).join(" ") : "لا توجد رتب إدارية محددة";
  const roleMention = cfg.attendanceRoleId ? `<@&${cfg.attendanceRoleId}>` : "غير محددة";

  const emb = new EmbedBuilder()
    .setTitle(`📊 بدء الاجتماع — ${meta.label}`)
    .setDescription(
      `🆔 **الروم**\n🔊 <#${vc.id}>\n\n` +
      `📌 **رتبة الحضور**\n${roleMention}\n\n` +
      `👥 **الأعضاء**\n${mentionsText}\n\n` +
      `🕒 وقت البدء: **${formatClock(now)}** | الحد الأدنى: **${reqMin} دقيقة**`
    )
    .setColor(0x0b0b0c)
    .setFooter({ text: "Made By 3mora" })
    .setTimestamp(now);

  await i.reply({ content: `تم بدء الاجتماع في <#${vc.id}>.`, ephemeral: true });
  await sendReport(i.guild, cfg, emb, adminIds.length ? mentionsText : "", i.channel);
} else if (i.commandName === "meeting-end") {
  if (!st.activeMeeting || st.activeMeeting.guildId !== i.guild.id) return i.reply({ content: "لا يوجد اجتماع نشط حالياً.", ephemeral: true });
  const m = st.activeMeeting;
  await i.guild.members.fetch().catch(() => null);
  syncVoice(i.guild, st, now);

  const reqMin = Number(m.requiredMinutes) || Number(cfg.requiredMinutes) || 15;
  const role = cfg.attendanceRoleId
    ? i.guild.roles.cache.get(cfg.attendanceRoleId) || (await i.guild.roles.fetch(cfg.attendanceRoleId).catch(() => null))
    : null;

  const ids = new Set([
    ...(m.adminIds || []),
    ...Object.keys(m.accumulatedMs || {}),
    ...Object.keys(m.activeSessions || {})
  ]);

  const attendedLines = [];
  const absentLines = [];

  for (const uid of ids) {
    const mins = Math.max(1, Math.floor((m.accumulatedMs[uid] || 0) / 60000));
    const rawMins = Math.floor((m.accumulatedMs[uid] || 0) / 60000);
    const mem = i.guild.members.cache.get(uid) || (await i.guild.members.fetch(uid).catch(() => null));
    const tag = mem ? `@${mem.user.username}` : `@${uid}`;

    if (rawMins >= reqMin) {
      attendedLines.push(`• <@${uid}> · **${tag}** ( ${uid} ) — حضر (${mins} دقيقة)`);
      if (mem && role && !mem.roles.cache.has(role.id)) await mem.roles.add(role).catch(() => null);
    } else {
      let warnSuffix = "";
      if (cfg.warningsEnabled) {
        st.warnings[uid] = (st.warnings[uid] || 0) + 1;
        warnSuffix = ` — ⛔ **${warningLabel(st.warnings[uid])}**`;
      }
      absentLines.push(`• <@${uid}> · **${tag}** ( ${uid} )${warnSuffix}`);
    }
  }

  st.activeMeeting = null;
  saveState(st);

  const meta = cfg.types[m.type] || cfg.types.high;
  const roleMention = cfg.attendanceRoleId ? `<@&${cfg.attendanceRoleId}>` : "غير محددة";
  const allAdminsText = (m.adminIds || []).length ? (m.adminIds || []).map((id) => `<@${id}>`).join(" ") : "—";
  const attendedBlock = attendedLines.length ? attendedLines.slice(0, 20).join("\n") : "لا يوجد";
  const absentBlock = absentLines.length ? absentLines.slice(0, 20).join("\n") : "لا يوجد";

  const emb = new EmbedBuilder()
    .setTitle(`📊 نتائج الاجتماع — ${meta.label}`)
    .setDescription(
      `🆔 **الروم**\n🔊 <#${m.voiceChannelId}>\n\n` +
      `📌 **رتبة الحضور**\n${roleMention}\n\n` +
      `👥 **الأعضاء**\n\n` +
      `حضور ✅ (${attendedLines.length}) — مكتمل الوقت (${attendedLines.length})\n` +
      `${attendedBlock}\n\n` +
      `-----------------\n` +
      `غياب ❌ (${absentLines.length})\n` +
      `${absentBlock}\n\n` +
      `🕒 وقت البداية: **${formatClock(m.startedAt)}** — وقت النهاية: **${formatClock(now)}**`
    )
    .setColor(0x0b0b0c)
    .setFooter({ text: "Made By 3mora" })
    .setTimestamp(now);

  await i.reply({ content: "تم إنهاء الاجتماع وإرسال التقرير.", ephemeral: true });
  await sendReport(i.guild, cfg, emb, allAdminsText !== "—" ? allAdminsText : "", i.channel);
} else if (i.commandName === "meeting-warnings") {
  const enabled = i.options.getBoolean("enabled", true);
  saveConfig({ ...cfg, warningsEnabled: enabled });
  await i.reply({ content: `تم ${enabled ? "تفعيل" : "إيقاف"} نظام الإنذارات التلقائية.`, ephemeral: true });
}
} finally { actionLock = false; }
});

client.login(process.env.TOKEN || process.env.DISCORD_TOKEN);