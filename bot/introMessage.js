const fs = require("fs");
const path = require("path");
const {
    AuditLogEvent,
    ContainerBuilder,
    MessageFlags,
    TextDisplayBuilder
} = require("discord.js");
const { getBotName } = require("./name.js");

// remember which dm was sent to which user, so the message can be edited
// instead of sent again.
const STATE_PATH = path.join(__dirname, "..", "data", "intro-messages.json");

let lastKnownState = {};

function loadState() {
    try {
        const parsed = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
        lastKnownState = parsed && typeof parsed === "object" ? parsed : {};
    } catch (error) {
        // keep the last readable snapshot; an empty state would drop records.
        if (error.code !== "ENOENT") {
            console.warn("introMessage: could not read state, keeping the last snapshot:", error.message);
        }
    }
    return lastKnownState;
}

function saveState(record) {
    try {
        fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
        // merge into the latest file so a concurrent welcome send isn't lost.
        const current = loadState();
        Object.assign(current, record);
        fs.writeFileSync(STATE_PATH, `${JSON.stringify(current, null, 2)}\n`);
    } catch (error) {
        console.warn("introMessage: could not save state:", error.message);
    }
}

// one welcome at a time per inviter, so overlapping joins can't duplicate DMs.
const pendingSends = new Map();

function withUserLock(userId, task) {
    const previous = pendingSends.get(userId) || Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    pendingSends.set(userId, next);
    next.finally(() => {
        if (pendingSends.get(userId) === next) pendingSends.delete(userId);
    }).catch(() => {});
    return next;
}

async function findInviterId(guild) {
    try {
        const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 5 });
        const entry = logs.entries.find(item => item.targetId === guild.client?.user?.id);
        if (entry?.executorId) return entry.executorId;
    } catch {
        // no View Audit Log permission: fall back to the owner.
    }
    return guild.ownerId;
}

function buildIntroPayload(botName, applicationId, adminCommandId) {
    const container = new ContainerBuilder();
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent([
            "## Getting started",
            `Thanks for using ${botName}! I can embed wiki pages from \`[[Page]]\` or \`{{Template}}\` links, search wikis, show speedrun leaderboards, user profiles and more.`,
            adminCommandId
                ? `Get started using the bot by setting up </panel:${adminCommandId}> now.`
                : "Get started using the bot by setting up `/panel` now."
        ].join("\n\n"))
    );

    const note = new TextDisplayBuilder().setContent(
        `-# Note: You are receiving this message because you authorized [${botName}](<https://discord.com/oauth2/authorize?client_id=${applicationId}>) to your profile or a server you manage.`
    );

    return { components: [container, note], flags: MessageFlags.IsComponentsV2 };
}

// sends (or refreshes) the welcome dm to whoever added the bot.
async function sendIntroMessage(client, guild, adminCommandId = null) {
    const inviterId = await findInviterId(guild);
    if (!inviterId) return null;
    return withUserLock(inviterId, () => deliverIntro(client, inviterId, adminCommandId));
}

async function deliverIntro(client, inviterId, adminCommandId) {
    const user = await client.users.fetch(inviterId).catch(() => null);
    if (!user) return null;

    let dm;
    try {
        dm = await user.createDM();
    } catch {
        // dms closed or blocked: leave it.
        return null;
    }

    const payload = buildIntroPayload(getBotName(), client.user?.id, adminCommandId);
    const state = loadState();
    const previous = state[inviterId];

    if (previous?.messageId && previous.channelId === dm.id) {
        try {
            const message = await dm.messages.fetch(previous.messageId);
            await message.edit(payload);
            return message;
        } catch {
            // gone or unreadable: fall through and send a new one.
        }
    }

    try {
        const message = await dm.send(payload);
        saveState({ [inviterId]: { channelId: dm.id, messageId: message.id } });
        return message;
    } catch {
        // dms blocked: leave it.
        return null;
    }
}

module.exports = { sendIntroMessage, buildIntroPayload, findInviterId };
