require("dotenv").config();

const { startStatusRotation } = require("./bot/presence.js");
const { buildDmCommands, syncGuildCommands } = require("./bot/commands.js");
const {
    handleInteraction,
    handleUserRequest,
    handleMultiplePageRequests,
    responseMap,
    botToAuthorMap,
    pruneMap
} = require("./bot/interactions.js");
const { findSyntaxMatches } = require("./bot/messageParser.js");
const { startDeletionWatch } = require("./bot/deletionWatch.js");
const { startTalkWatch } = require("./bot/talkWatch.js");
const { startTracker } = require("./functions/tracker.js");
const { startEventTracker } = require("./functions/eventTracker.js");
const { sendIntroMessage } = require("./bot/introMessage.js");
const {
    getServerFeature,
    getDefaultWikiKey,
    getServerWikis,
    getServerWikiMap,
    isWikiEnabled,
    applyServerProfile,
    captureServerProfile,
    archiveServerConfig,
    restoreServerConfig,
    startConfigBackups
} = require("./functions/serverConfig.js");

const {
    Client,
    GatewayIntentBits,
    MessageFlags,
    Partials
} = require("discord.js");

const {
    INLINE_TEXT
} = require("./config.js");
const { setDiscordBotName } = require("./bot/name.js");

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;

// -------------------- UTILITIES --------------------
// Wiki presets and prefixes are resolved per server, because /admin can add
// custom wiki presets to a single server.
function getServerWikisAndPrefixes(guildId) {
    const wikis = getServerWikis(guildId);
    const prefixMap = {};
    for (const [key, wiki] of Object.entries(wikis)) {
        if (wiki?.prefix) prefixMap[String(wiki.prefix).toLowerCase()] = key;
    }
    return { wikis, prefixMap };
}

// -------------------- CLIENT SETUP --------------------
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.DirectMessageReactions,
        GatewayIntentBits.MessageContent,
    ],
    partials: [Partials.Channel, Partials.Message, Partials.Reaction],
});

client.once("ready", async () => {
    console.log(`Logged in as ${client.user.tag}`);
    setDiscordBotName(client.user.username);
    startStatusRotation(client);

    // Bring back archived settings before anything reads the configuration.
    for (const guild of client.guilds.cache.values()) {
        if (restoreServerConfig(guild.id)) {
            console.log(`Restored archived settings for ${guild.name || guild.id}.`);
        }
    }

    // Capture whatever Discord still has after a redeploy before commands are
    // registered, because capturing can mark a server as configured. The
    // profile itself is not re-applied on startup: Discord already keeps it,
    // and re-uploading avatars hits the avatar rate limit.
    for (const guild of client.guilds.cache.values()) {
        captureServerProfile(guild);
    }

    startDeletionWatch(client);
    startTalkWatch(client);
    startConfigBackups();

    try {
        console.log("Registering slash commands...");
        // The global copy is for DMs/private channels only. Every server gets
        // its own registration, so disabled commands simply do not exist there.
        await client.application.commands.set(buildDmCommands());
        for (const guild of client.guilds.cache.values()) {
            await syncGuildCommands(guild).catch(err =>
                console.error(`Failed to register commands in ${guild.name}:`, err)
            );
        }
        console.log("✅ Registered slash commands.");
    } catch (err) {
        console.error("Failed to register commands:", err);
    }
});

client.on("guildCreate", async guild => {
    if (restoreServerConfig(guild.id)) {
        console.log(`Restored archived settings for ${guild.name || guild.id}.`);
    }

    let adminCommandId = null;
    try {
        const registered = await syncGuildCommands(guild);
        adminCommandId = registered?.find?.(command => command.name === "setup")?.id || null;
    } catch (err) {
        console.error(`Failed to register commands in ${guild.name}:`, err);
    }

    applyServerProfile(guild).catch(err =>
        console.warn(`Failed to apply server profile in ${guild.name}:`, err.message)
    );

    // DM whoever added the bot a short welcome (or refresh the previous one).
    sendIntroMessage(client, guild, adminCommandId).catch(err =>
        console.warn(`Failed to send the intro message for ${guild.name}:`, err.message)
    );
});

client.on("guildDelete", guild => {
    // A Discord outage marks the guild unavailable; it was not removed.
    if ("available" in guild && !guild.available) return;
    if (archiveServerConfig(guild.id)) {
        console.log(`Archived saved settings for ${guild.name || guild.id}.`);
    }
});

// Events
function isUnknownMessageError(error) {
    return error?.code === 10008 || error?.rawError?.code === 10008;
}

function getWikiAndPageFromMatch(match, channel) {
    const isTemplate = match[2] !== undefined;
    const prefix = match[1] || match[3];
    const matchedRaw = (match[2] || match[4]).trim();
    // A leading colon means "main namespace" in wikitext ({{:Page}}, [[:Page]]).
    const escapeDefaultNamespace = matchedRaw.startsWith(":");
    const matchedPageName = escapeDefaultNamespace ? matchedRaw.slice(1).trim() : matchedRaw;
    let rawPageName = matchedPageName;

    // The channel's wiki is also the source wiki for resolving unknown
    // interwiki prefixes. Keep this lookup available for both unprefixed
    // pages and prefixes that are not configured in config.js.
    const channelAndCategoryIds = [
        channel?.id,
        channel?.parentId,
        channel?.parent?.id,
        channel?.parent?.parentId,
        channel?.parent?.parent?.id
    ].filter(Boolean).map(String);
    // Keep message handling alive if an older/misconfigured deployment has
    // no WIKI_MAP export yet. The default wiki still handles the message.
    const wikiMap = getServerWikiMap(channel?.guildId);
    const { wikis: serverWikis, prefixMap } = getServerWikisAndPrefixes(channel?.guildId);
    const configuredId = channelAndCategoryIds.find(id => wikiMap[id]);
    const mappedWikiKey = configuredId ? wikiMap[configuredId] : null;
    // A channel mapping only counts when its wiki is enabled in this server.
    const defaultWikiKey = (mappedWikiKey && isWikiEnabled(channel?.guildId, mappedWikiKey) ? mappedWikiKey : null)
        || getDefaultWikiKey(channel?.guildId)
        || Object.keys(serverWikis)[0];
    const defaultWikiConfig = serverWikis[defaultWikiKey];

    let wikiConfig = null;
    if (prefix) {
        // Explicit prefixes override the wiki configured for this channel.
        wikiConfig = serverWikis[prefixMap[prefix.toLowerCase()]];
        // Unknown prefixes may be MediaWiki interwiki prefixes. Keep the
        // original prefix in the page name until handleUserRequest confirms
        // it through the source wiki's interwiki map. This also preserves
        // ordinary local namespaces such as [[File:...]].
        if (!wikiConfig) {
            rawPageName = `${prefix}:${matchedPageName}`;
            wikiConfig = defaultWikiConfig;
        }
    } else {
        wikiConfig = defaultWikiConfig;
    }

    const rawLower = rawPageName.toLowerCase();
    if (rawLower.startsWith("mw:")) {
        rawPageName = "MediaWiki:" + rawPageName.slice(3).trim();
    } else if (rawLower.startsWith("t:")) {
        rawPageName = "Template:" + rawPageName.slice(2).trim();
    }

    // Template embeds default to the Template: namespace, like wikitext.
    // {{:this}} (or an explicit namespace such as {{Help:this}}) opts out.
    if (isTemplate && !escapeDefaultNamespace && !rawPageName.includes(":")) {
        rawPageName = `Template:${rawPageName}`;
    }

    return { wikiConfig, rawPageName, label: matchedPageName };
}

function getWikiAndPages(messageContent, channel) {
    if (typeof messageContent !== "string") return [];
    return findSyntaxMatches(messageContent)
        .map(match => getWikiAndPageFromMatch(match, channel))
        .filter(Boolean);
}

client.on("messageCreate", async (message) => {
    try {
        if (message.author?.bot) return;
        if (INLINE_TEXT === false || !getServerFeature(message.guildId, 'inlineText')) return;

        const pageRequests = getWikiAndPages(message.content, message.channel);
        if (pageRequests.length > 1) {
            const response = await handleMultiplePageRequests(pageRequests, message);
            if (response && response.id) {
                responseMap.set(message.id, response.id);
                botToAuthorMap.set(response.id, message.author.id);
                pruneMap(responseMap);
                pruneMap(botToAuthorMap);
            }
            return;
        }

        const res = pageRequests[0] || null;
        if (!res) return;

        const { wikiConfig, rawPageName } = res;
        if (wikiConfig) {
            const response = await handleUserRequest(wikiConfig, rawPageName, message);
            if (response && response.id) {
                responseMap.set(message.id, response.id);
                botToAuthorMap.set(response.id, message.author.id);
                pruneMap(responseMap);
                pruneMap(botToAuthorMap);
            }
        }
    } catch (err) {
        // A user can delete the source message while the wiki request is in
        // flight. Discord then rejects the eventual reply with 10008.
        if (!isUnknownMessageError(err)) {
            console.error("Error handling message:", err);
        }
    }
});

client.on("messageUpdate", async (oldMessage, newMessage) => {
    if (newMessage.partial) {
        try {
            await newMessage.fetch();
        } catch (err) {
            console.warn("Failed to fetch updated message:", err.message);
            return;
        }
    }

    if (oldMessage.partial) {
        try {
            await oldMessage.fetch();
        } catch (err) {
            console.warn("Failed to fetch old message content for update comparison:", err.message);
        }
    }

    if (newMessage.author?.bot) return;
    if (oldMessage.content === newMessage.content) return;
    if (!responseMap.has(newMessage.id)) return;
    if (INLINE_TEXT === false || !getServerFeature(newMessage.guildId, 'inlineText')) return;

    const pageRequests = getWikiAndPages(newMessage.content, newMessage.channel);
    const res = pageRequests[0] || null;
    if (!res) return;

    const { wikiConfig, rawPageName } = res;
    const botMessageId = responseMap.get(newMessage.id);

    try {
        const botMessage = await newMessage.channel.messages.fetch(botMessageId);
        if (botMessage) {
            const response = pageRequests.length > 1
                ? await handleMultiplePageRequests(pageRequests, newMessage, botMessage)
                : await handleUserRequest(wikiConfig, rawPageName, newMessage, botMessage);
            if (response && response.id) {
                botToAuthorMap.set(response.id, newMessage.author.id);
                pruneMap(botToAuthorMap);
            }
        }
    } catch (err) {
        console.warn("Failed to fetch bot message for update:", err.message);
    }
});

client.on("messageReactionAdd", async (reaction, user) => {
    if (user.bot) return;
    if (reaction.partial) {
        try {
            await reaction.fetch();
        } catch (error) {
            if (!isUnknownMessageError(error)) {
                console.error("Something went wrong when fetching the reaction:", error);
            }
            return;
        }
    }

    const emoji = reaction.emoji.name?.toLowerCase();
    if (emoji === "🗑️" || emoji === "wastebucket") {
        const message = reaction.message;
        // Do not let an incomplete partial payload bypass the bot-message check.
        if (!message.author?.id || message.author.id !== client.user.id) return;

        let originalAuthorId = botToAuthorMap.get(message.id);


        if (!originalAuthorId && message.reference?.messageId) {
            try {
                const referencedMsg = await message.channel.messages.fetch(message.reference.messageId);
                originalAuthorId = referencedMsg.author?.id;
                // Cache it for next time
                if (originalAuthorId) {
                    botToAuthorMap.set(message.id, originalAuthorId);
                    pruneMap(botToAuthorMap);
                }
            } catch (err) {
                console.warn(`Failed to fetch referenced message ${message.reference.messageId} for bot message ${message.id}:`, err);
            }
        }

        if (originalAuthorId && user.id === originalAuthorId) {
            try {
                await message.delete();
                botToAuthorMap.delete(message.id);
            } catch (err) {
                console.warn("Failed to delete message on reaction:", err.message);
            }
        }
    }
});

client.on("interactionCreate", interaction => {
    handleInteraction(interaction).catch(error => {
        console.error("Error handling interaction:", error);
        const payload = {
            content: "An error occurred while processing this interaction.",
            flags: MessageFlags.Ephemeral
        };
        if (interaction.deferred || interaction.replied) {
            interaction.followUp(payload).catch(() => {});
        } else {
            interaction.reply(payload).catch(() => {});
        }
    });
});

// The trackers share this client and register their own ready/interval handlers.
startTracker(client);
startEventTracker(client);

client.login(DISCORD_TOKEN);
