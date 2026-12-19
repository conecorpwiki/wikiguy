const {
    findCanonicalTitle,
    getPageData,
    getSectionContent,
    getSectionChoices,
    linkIntroductionPageName,
    resolveInterwikiPage,
} = require("../functions/page.js");
const { getRandomPage, getRandomRootPage, getRandomCategoryMember } = require("../functions/random.js");
const { getUserProfile } = require("../functions/user.js");
const { handleFileRequest } = require("../functions/file.js");
const { handleContribScoresRequest } = require("../functions/contribs.js");
const {
    handleSpeedrunRequest,
    SB64_VARIABLES,
    SB64_DEFAULTS,
    SR_CATEGORY_IDS,
    SR_VARIABLES,
    SR_DEFAULTS,
    UTG_VARIABLES
} = require("../functions/speedrun.js");
const { findOutfit, getOutfitChoices, buildOutfitResponse } = require("../functions/cosmetic.js");
const { parsePlaceId, fetchRobloxGame, buildGameMessage, fetchUniversePlaces, fetchPlaceIcon, buildPlaceDetailsMessage } = require("../functions/robloxGame.js");
const { handleAdminInteraction, buildModal } = require("./adminPanel.js");
const { handleUploadInteraction } = require("./uploadfile.js");
const {
    getServerCommandEnabled,
    isSpeedrunGameEnabled,
    getEnabledWikiKeys,
    getDefaultWikiKey,
    getServerWiki,
    getServerWikis,
    getServerConfig,
    getSavedConfig,
    getContribsEmoji,
    getUserLookupConfig,
    getInterwikiRoles,
    getInterwikiUsers,
    getServerFeature,
    isWikiEnabled
} = require("../functions/serverConfig.js");
const {
    WIKIS,
    NOT_FOUND_DELETE_MS,
    COSMETIC
} = require("../config.js");
const { getBotName, getBotUserAgent } = require("./name.js");
const { fetch, truncateToParagraphs: truncateContentToParagraphs, assertJsonResponse } = require("../functions/utils.js");
const { exportConfig } = require("../functions/configTransfer.js");

const {
    ContainerBuilder,
    SectionBuilder,
    TextDisplayBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    ButtonBuilder,
    ButtonStyle,
    ActionRowBuilder,
    AttachmentBuilder,
    MessageFlags
} = require("discord.js");


const responseMap = new Map();
const botToAuthorMap = new Map();
const SINGLE_WIKI_KEY = Object.keys(WIKIS).length === 1 ? Object.keys(WIKIS)[0] : null;

function isContribScoreEnabled(guildId) {
    // dms have no server configuration, and /contribs is registered there.
    if (!guildId) return true;
    return getServerCommandEnabled(guildId, 'contribs') && getServerFeature(guildId, 'contributionScores');
}

function getRequestedWikiOption(interaction) {
    try {
        return interaction.options.getString('wiki');
    } catch {
        return null;
    }
}

function getInteractionWikiKey(interaction, allowRandom = false) {
    const requested = getRequestedWikiOption(interaction);
    if (requested) return requested;
    const serverDefault = getDefaultWikiKey(interaction.guildId);
    if (serverDefault) return serverDefault;
    return SINGLE_WIKI_KEY || (allowRandom ? nextRandomWikiKey(interaction.guildId) : null);
}

function getEphemeralReplyOptions(interaction) {
    return interaction.options.getBoolean('ephemeral') ? { flags: MessageFlags.Ephemeral } : {};
}

function getWikiDisplayName(wikiConfig) {
    return String(wikiConfig.name || '').replace(/\s+Wiki$/i, '');
}

function nextRandomWikiKey(guildId) {
    const enabled = getEnabledWikiKeys(guildId);
    const keys = enabled.length ? enabled : Object.keys(WIKIS);
    return keys[Math.floor(Math.random() * keys.length)];
}

// suggested wiki hosts for the url option (autocomplete only; any URL works).
const WIKI_URL_SUGGESTIONS = [
    "tagging.wiki", "farm.miraheze.org", "fischipedia.org", "sb64.conecorp.cc", "sr.conecorp.cc",
    "abj.conecorp.cc", "doorsgame.wiki", "zh.doorsgame.wiki", "pt-br.doorsgame.wiki",
    "fr.doorsgame.wiki", "pl.doorsgame.wiki", "de.doorsgame.wiki", "ru.doorsgame.wiki",
    "wiki.blockate.com", "housing.miraheze.org", "sewh.miraheze.org", "cafe.miraheze.org"
];

function getRequestedUrlOption(interaction) {
    try {
        return interaction.options.getString('url');
    } catch {
        return null;
    }
}

function isPublicHostname(host) {
    const lower = String(host || "").toLowerCase();
    if (!lower || lower === "localhost" || lower.endsWith(".localhost") ||
        lower.endsWith(".local") || lower.endsWith(".internal")) return false;

    const ipv4 = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
        const [a, b] = ipv4.slice(1).map(Number);
        if (a === 0 || a === 10 || a === 127) return false;
        if (a === 169 && b === 254) return false;
        if (a === 172 && b >= 16 && b <= 31) return false;
        if (a === 192 && b === 168) return false;
        if (a === 100 && b >= 64 && b <= 127) return false;
    }

    if (lower.startsWith("[") || lower.includes(":")) {
        const bare = lower.replace(/^\[|\]$/g, "");
        if (bare === "::1" || bare.startsWith("fc") || bare.startsWith("fd") || bare.startsWith("fe80")) return false;
    }
    return true;
}

// dms (and private channels) take a wiki URL instead of a preset key.
function wikiFromUrl(rawUrl) {
    const cleaned = String(rawUrl || "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    const host = cleaned.split("/")[0].toLowerCase();
    if (!host) return null;
    // only public destinations are allowed for URL-derived wikis.
    if (!isPublicHostname(host)) return null;

    const match = Object.values(WIKIS).find(wiki => {
        try {
            return new URL(wiki.baseUrl).host.toLowerCase() === host;
        } catch {
            return false;
        }
    });
    if (match) return match;

    return {
        name: host,
        baseUrl: `https://${host}`,
        apiEndpoint: `https://${host}/w/api.php`,
        articlePath: `https://${host}/`,
        prefix: host.split(".")[0].slice(0, 16)
    };
}

function resolveWikiConfig(interaction, allowRandom = false) {
    const url = getRequestedUrlOption(interaction);
    if (url) return wikiFromUrl(url);
    const key = getInteractionWikiKey(interaction, allowRandom);
    return getServerWiki(interaction.guildId, key);
}

// /cosmetic reads the wiki configured for this server (defaults to the UTG wiki).
function getCosmeticWikiConfig(guildId) {
    const key = getServerConfig(guildId)?.cosmeticWiki || 'untitled-tag-game';
    return getServerWiki(guildId, key) || getServerWiki(guildId, 'untitled-tag-game');
}

function pruneMap(map, maxSize = 1000) {
    while (map.size > maxSize) {
        const firstKey = map.keys().next().value;
        map.delete(firstKey);
    }
}

function sendInteractionError(interaction, error, tag) {
    console.error(`Error handling ${tag} interaction:`, error);
    if (error?.code === 10062) {
        console.error(`Failed to respond to ${tag}: interaction expired or was already acknowledged.`);
        return;
    }

    const errorMsg = { content: 'An error occurred while processing your request.', flags: MessageFlags.Ephemeral };
    if (interaction.replied || interaction.deferred) {
        return interaction.followUp(errorMsg).catch(() => {});
    } else {
        return interaction.reply(errorMsg).catch(() => {});
    }
}

async function fetchWikiChoices(wikiConfig, params, listKey, isFileSearch) {
    try {
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
            headers: { "User-Agent": getBotUserAgent() },
            signal: AbortSignal.timeout(3000)
        });
        if (!res.ok) {
            console.warn(`Wiki API returned ${res.status} for ${listKey} (${wikiConfig.apiEndpoint})`);
            return [];
        }
        await assertJsonResponse(res);

        const json = await res.json();
        const items = json.query?.[listKey] || [];
        const results = [];

        for (const item of items) {
            let title = item.title ?? item.name ?? item.userid;
            let value = title;

            if (isFileSearch && title.toLowerCase().startsWith('file:')) {
                title = title.slice(5);
                value = value.slice(5);
            }

            if (title.length > 100) continue;
            results.push({ name: title, value: value });
        }
        return results;
    } catch (err) {
        console.error(`Fetch error for ${listKey}:`, err);
        return [];
    }
}

async function getCategoryChoices(wikiConfig, prefix) {
    try {
        const params = new URLSearchParams({
            action: 'query',
            format: 'json',
            formatversion: '2',
            list: 'allcategories',
            acprefix: String(prefix || '').trim(),
            aclimit: '25',
            acprop: 'size'
        });
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
            headers: { "User-Agent": getBotUserAgent() },
            signal: AbortSignal.timeout(3000)
        });
        if (!res.ok) return [];
        const json = await res.json();
        // older wikis return the name as `*`, some as `category`, newer as `name`.
        return (json.query?.allcategories || [])
            .map(category => ({
                name: String(category.name ?? category.category ?? category["*"] ?? ""),
                size: category.size
            }))
            .filter(category => category.name && category.name.length <= 100 && (category.size === undefined || Number(category.size) > 0))
            .map(category => ({ name: category.name, value: category.name }));
    } catch (err) {
        console.warn("Failed to fetch categories:", err.message);
        return [];
    }
}

async function getAutocompleteChoices(wikiConfig, listType, prefix) {
    if (listType === 'allusers') {
        const params = new URLSearchParams({ action: 'query', format: 'json', list: 'allusers', auprefix: prefix.trim(), aulimit: '25' });
        return await fetchWikiChoices(wikiConfig, params, 'allusers', false);
    }
    const isFileSearch = listType === 'allimages';
    const namespace = isFileSearch ? '6' : '0';
    let searchPrefix = prefix.trim();

    if (isFileSearch && searchPrefix.toLowerCase().startsWith('file:')) {
        searchPrefix = searchPrefix.slice(5).trim();
    }

    if (searchPrefix === '') {
        const params = new URLSearchParams({
            action: 'query',
            format: 'json',
            list: listType,
            [isFileSearch ? 'aiprefix' : 'apprefix']: '',
            [isFileSearch ? 'ailimit' : 'aplimit']: '25'
        });
        return await fetchWikiChoices(wikiConfig, params, listType, isFileSearch);
    }

    const psParams = new URLSearchParams({
        action: 'query',
        format: 'json',
        list: 'prefixsearch',
        pssearch: searchPrefix,
        psnamespace: namespace,
        pslimit: '25'
    });

    const srParams = new URLSearchParams({
        action: 'query',
        format: 'json',
        list: 'search',
        srsearch: `intitle:"${searchPrefix.replace(/"/g, '')}"`,
        srnamespace: namespace,
        srlimit: '25'
    });

    const [psResults, srResults] = await Promise.all([
        fetchWikiChoices(wikiConfig, psParams, 'prefixsearch', isFileSearch),
        fetchWikiChoices(wikiConfig, srParams, 'search', isFileSearch)
    ]);

    const seen = new Set();
    const finalChoices = [];

    for (const choice of [...psResults, ...srResults]) {
        const key = choice.value.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            finalChoices.push(choice);
            if (finalChoices.length >= 25) break;
        }
    }

    return finalChoices;
}

const sharp = (() => {
    try {
        return require("sharp");
    } catch {
        return null;
    }
})();

// interwiki links can be restricted to specific users/roles per server.
function canUseInterwiki(source) {
    const guildId = source?.guildId;
    if (!guildId) return true;

    const roles = getInterwikiRoles(guildId);
    const users = getInterwikiUsers(guildId);
    const allowed = [...roles, ...users];
    // empty (or @everyone) means everyone.
    if (allowed.length === 0 || roles.includes(String(guildId))) return true;

    const member = source.member;
    if (!member) return false;
    if (users.includes(member.id)) return true;
    return Boolean(member.roles?.cache?.some(role => roles.includes(role.id)));
}

// resolves a discord username (from wiki socials) to a user id. cached users
// first, then a member search when the GuildMembers intent allows it; with no
// match the caller keeps the normal wiki link.
async function resolveDiscordUserId(source, discordUsername) {
    const name = String(discordUsername || "").trim().toLowerCase();
    if (!name) return null;

    // exact username or display name (global name), case-insensitive.
    const matchesName = user =>
        String(user?.username || "").toLowerCase() === name ||
        String(user?.globalName || "").toLowerCase() === name;

    const cached = source.client?.users?.cache?.find(matchesName);
    if (cached) {
        // console.log(`Discord user resolved from cache: ${cached.username} (${cached.id})`);
        return cached.id;
    }

    const guild = source.guild;
    if (guild?.members && typeof guild.members.search === "function") {
        try {
            const members = await guild.members.search({ query: discordUsername, limit: 10 });
            const member = members?.find?.(item => matchesName(item.user));
            if (member) return member.id;
        } catch (error) {
            // missing intent or permissions: fall back to the wiki link.
            console.warn(`Member search for "${discordUsername}" failed (${error.code || "error"}):`, error.message);
        }
    }
    return null;
}

// rasterizes an SVG page image with sharp and attaches it, so the embed does
// not depend on the wiki's thumbnail rendering. falls back to the wiki's PNG.
function isSvgUrl(value) {
    return /\.svg($|[?/])/i.test(String(value || ""));
}

function isPublicHttpUrl(value) {
    try {
        const url = new URL(String(value));
        if (url.protocol !== "http:" && url.protocol !== "https:") return false;
        return isPublicHostname(url.hostname);
    } catch {
        return false;
    }
}

async function resolvePageImage(imageUrl, imageSvgUrl) {
    // only rasterize when there really is an SVG to convert.
    if (!imageSvgUrl || !isSvgUrl(imageSvgUrl) || !sharp || !isPublicHttpUrl(imageSvgUrl)) {
        return { url: imageUrl, files: [] };
    }
    try {
        const res = await fetch(imageSvgUrl, {
            headers: { "User-Agent": getBotUserAgent() },
            signal: AbortSignal.timeout(8000)
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = Buffer.from(await res.arrayBuffer());
        if (!/svg/i.test(res.headers.get("content-type") || "") && !/<svg[\s>]/i.test(body.subarray(0, 512).toString("utf8"))) {
            throw new Error("response is not an SVG");
        }
        const buffer = await sharp(body, { density: 192 }).png().toBuffer();
        const name = `page-image-${Date.now()}.png`;
        return { url: `attachment://${name}`, files: [new AttachmentBuilder(buffer, { name })] };
    } catch (error) {
        console.warn("Could not rasterize the page image, using the wiki thumbnail:", error.message);
        return { url: imageUrl, files: [] };
    }
}

// emojis that discord rejected once aren't used again this process.
const invalidEmojis = new Set();

function safeEmoji(emoji) {
    if (!emoji) return null;
    const id = typeof emoji === "object" ? emoji.id : String(emoji);
    return id && invalidEmojis.has(id) ? null : emoji;
}

function isInvalidEmojiError(error) {
    const text = JSON.stringify(error?.rawError || error?.message || "");
    return error?.code === 50035 && text.includes("COMPONENT_INVALID_EMOJI");
}

// converts builders to raw component json with every emoji removed.
function withoutEmojis(components) {
    const walk = node => {
        if (!node || typeof node !== "object") return node;
        if (Array.isArray(node)) return node.map(walk);
        const copy = { ...node };
        delete copy.emoji;
        for (const [key, value] of Object.entries(copy)) copy[key] = walk(value);
        return copy;
    };
    return (components || []).map(component =>
        walk(typeof component?.toJSON === "function" ? component.toJSON() : component)
    );
}

function buildPageEmbed(title, content, imageUrl, wikiConfig, gallery = null, buttonEmoji = null) {
    const container = new ContainerBuilder();

    const hasContent = content && content !== "No content available.";
    const hasGallery = gallery && gallery.length > 0;
    // embed every item up to nine; anything beyond that goes behind the
    // overflow button. this is used by both the media gallery and the button.
    const galleryLimit = hasGallery ? Math.min(gallery.length, 9) : 0;

    const isOnlyGalleryHeader = hasContent && content.trim() === "## Gallery";
    const shouldShowTextSection = hasContent && !(isOnlyGalleryHeader && hasGallery);

    const showEmbed = shouldShowTextSection || hasGallery;
    let hasBody = false;

    if (showEmbed) {
        const mainSection = new SectionBuilder();

        if (shouldShowTextSection) {
            const hasImage = !hasGallery && typeof imageUrl === "string" && imageUrl.trim() !== "";
            if (hasImage) {
                mainSection.addTextDisplayComponents([new TextDisplayBuilder().setContent(content)]);
                mainSection.setThumbnailAccessory(thumbnail => thumbnail.setURL(imageUrl));
                container.addSectionComponents(mainSection);
            } else {
                container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
            }
            hasBody = true;
        }

        if (hasGallery) {
            const mediaGallery = new MediaGalleryBuilder();
            gallery.slice(0, galleryLimit).forEach(item => {
                const galleryItem = new MediaGalleryItemBuilder().setURL(item.url);
                if (item.caption) {
                    galleryItem.setDescription(item.caption.slice(0, 1000));
                }
                mediaGallery.addItems(galleryItem);
            });
            container.addMediaGalleryComponents(mediaGallery);
            hasBody = true;
        }
    }

    let actionRow = null;
    if (title) {
        try {
            const pageUrl = getPageUrl(title, wikiConfig);

            const row = new ActionRowBuilder();
            const btn = new ButtonBuilder()
                .setLabel((title === "Special:ContributionScores" ? "View list" : String(title)).slice(0, 80))
                .setStyle(ButtonStyle.Link)
                .setURL(pageUrl);

            const emoji = safeEmoji(buttonEmoji || wikiConfig.emoji);
            if (emoji) {
                btn.setEmoji(emoji);
            }

            if (btn) row.addComponents(btn);
            if (hasGallery && gallery.length > galleryLimit) {
                row.addComponents(new ButtonBuilder()
                    .setLabel(`View ${gallery.length - galleryLimit} more`.slice(0, 80))
                    .setStyle(ButtonStyle.Link)
                    .setURL(pageUrl));
            }
            if (row.components.length > 0) actionRow = row;
        } catch (err) {
            console.warn("Failed to build link button:", err.message);
        }
    }

    // nothing but a button: send the button on its own, without a container.
    if (!hasBody && actionRow) return actionRow;
    if (actionRow) container.addActionRowComponents(actionRow);
    return container;
}

function getPageUrl(title, wikiConfig) {
    if (title === "Special:ContributionScores") {
        return `${wikiConfig.articlePath}Special:ContributionScores?utm_source=${encodeURIComponent(getBotName())}`;
    }

    const titleStr = String(title);
    const separator = titleStr.includes(" § ") ? " § " : "#";
    const index = titleStr.indexOf(separator);
    const pageOnly = index === -1 ? titleStr : titleStr.slice(0, index);
    const fragment = index === -1 ? undefined : titleStr.slice(index + separator.length);
    const parts = pageOnly.split(':').map(part => encodeURIComponent(part.replace(/ /g, "_")));
    const anchor = fragment ? `#${encodeURIComponent(fragment.replace(/ /g, '_'))}` : '';
    return `${wikiConfig.articlePath}${parts.join(':')}?utm_source=${encodeURIComponent(getBotName())}${anchor}`;
}

function buildPageButtons(pageRequests) {
    const rows = [];

    for (let index = 0; index < pageRequests.length && index < 25; index += 5) {
        const row = new ActionRowBuilder();
        for (const request of pageRequests.slice(index, index + 5)) {
            const button = new ButtonBuilder()
                .setLabel(String(request.label || request.rawPageName).slice(0, 80))
                .setStyle(ButtonStyle.Link)
                .setURL(getPageUrl(request.rawPageName, request.wikiConfig));
            if (request.wikiConfig.emoji) button.setEmoji(request.wikiConfig.emoji);
            row.addComponents(button);
        }
        rows.push(row);
    }

    return rows;
}

function isInteractionTarget(target) {
    return Boolean(target && (target.editReply || target.followUp));
}

function scheduleNotFoundDeletion(response, target) {
    // single-link "not found" replies are temporary, and only regular
    // messages (not interactions) can be deleted by the bot.
    if (isInteractionTarget(target) || !response?.delete) return;
    const deleteTimeout = setTimeout(() => response.delete().catch(() => {}), NOT_FOUND_DELETE_MS);
    deleteTimeout.unref?.();
}

async function handleMultiplePageRequests(pageRequests, messageOrInteraction, botMessageToEdit = null) {
    // confirm each page exists and keep its canonical title so button labels
    // use the page's real capitalisation instead of the text the user typed.
    const resolved = await Promise.all(pageRequests.map(async request => {
        const rawName = String(request.rawPageName);
        const hashIndex = rawName.indexOf('#');
        const pageNameOnly = (hashIndex === -1 ? rawName : rawName.slice(0, hashIndex)).trim();
        const fragment = hashIndex === -1 ? '' : rawName.slice(hashIndex + 1).trim();

        const localPage = await getPageData(pageNameOnly, request.wikiConfig);
        if (localPage) {
            return {
                request,
                label: `${localPage.canonical}${fragment ? `#${fragment}` : ''}`
            };
        }

        const interwikiPage = canUseInterwiki(messageOrInteraction)
            ? await resolveInterwikiPage(request.rawPageName, request.wikiConfig)
            : null;
        if (!interwikiPage) return { request, label: null };

        return {
            request: {
                ...request,
                wikiConfig: interwikiPage.wikiConfig,
                rawPageName: interwikiPage.pageName
            },
            label: interwikiPage.pageName
        };
    }));

    const validRequests = [];
    const missingByWiki = new Map();

    for (const { request, label } of resolved) {
        if (label) {
            validRequests.push({ ...request, label });
            continue;
        }

        const wikiConfig = request.wikiConfig;
        const wikiKey = wikiConfig.baseUrl || wikiConfig.name;
        if (!missingByWiki.has(wikiKey)) {
            missingByWiki.set(wikiKey, { wikiConfig, pageNames: [] });
        }
        missingByWiki.get(wikiKey).pageNames.push(request.rawPageName);
    }

    let buttonsResponse = null;
    if (validRequests.length > 0) {
        const payload = {
            content: "",
            components: buildPageButtons(validRequests),
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: { parse: [], repliedUser: false }
        };

        if (botMessageToEdit) {
            buttonsResponse = await botMessageToEdit.edit(payload);
        } else if (isInteractionTarget(messageOrInteraction)) {
            if (messageOrInteraction.replied) buttonsResponse = await messageOrInteraction.followUp(payload);
            else if (messageOrInteraction.deferred) buttonsResponse = await messageOrInteraction.editReply(payload);
            else buttonsResponse = await messageOrInteraction.reply(payload);
        } else if (typeof messageOrInteraction.reply === "function") {
            buttonsResponse = await messageOrInteraction.reply(payload);
        } else {
            buttonsResponse = await messageOrInteraction.channel?.send(payload);
        }
    } else if (botMessageToEdit) {
        // nothing valid remains after an edit, so remove the stale button message.
        await botMessageToEdit.delete().catch(() => {});
    }

    // missing pages are reported in a separate, temporary message. when several
    // are missing from the same wiki they're joined with commas in one notice.
    for (const { wikiConfig, pageNames } of missingByWiki.values()) {
        const subject = pageNames.length === 1
            ? `Page "${pageNames[0]}"`
            : `Pages "${pageNames.join(', ')}"`;
        const notice = {
            content: `${subject} not found on [${getWikiDisplayName(wikiConfig)}](<${wikiConfig.baseUrl}>).`,
            components: [],
            flags: MessageFlags.Ephemeral,
            allowedMentions: { parse: [] }
        };

        let noticeResponse;
        if (isInteractionTarget(messageOrInteraction)) {
            if (messageOrInteraction.replied || messageOrInteraction.deferred) {
                noticeResponse = await messageOrInteraction.followUp(notice);
            } else {
                noticeResponse = await messageOrInteraction.reply(notice);
            }
        } else if (typeof messageOrInteraction.reply === "function") {
            noticeResponse = await messageOrInteraction.reply(notice);
        } else {
            noticeResponse = await messageOrInteraction.channel?.send(notice);
        }
        scheduleNotFoundDeletion(noticeResponse, messageOrInteraction);
    }

    return buttonsResponse;
}

function buildUserEmbed(profile, wikiConfig, discordId = null) {
    const container = new ContainerBuilder();
    const groupText = profile.groups.length > 1
        ? `${profile.groups.slice(0, -1).join(", ")} & ${profile.groups.at(-1)}`
        : profile.groups[0] || "";
    const groupLine = groupText ? `-# ${groupText}` : "";
    const heading = discordId
        ? `## <@${discordId}>`
        : `## [@${profile.username}](${profile.profileUrl})`;
    const content = [
        heading,
        groupLine,
        profile.content ? truncateContentToParagraphs(profile.content, 2, 500) : ""
    ].filter(Boolean).join("\n");

    const section = new SectionBuilder();
    section.addTextDisplayComponents([new TextDisplayBuilder().setContent(content)]);
    if (profile.avatarUrl) {
        section.setThumbnailAccessory(thumbnail => thumbnail.setURL(profile.avatarUrl));
    }
    if (profile.avatarUrl) {
        container.addSectionComponents(section);
    } else {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
    }

    // Socials from the wiki's user profile extension, as icon-only link buttons.
    const socials = profile.socials || {};
    const socialValue = key => {
        const value = socials[key];
        return typeof value === "string" && value.trim() ? value.trim() : null;
    };
    const socialButtons = [];

    const twitter = socialValue("profile-twitter");
    if (twitter) {
        socialButtons.push(new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setURL(`https://x.com/${twitter.replace(/^@/, "")}`)
            .setEmoji({ id: "1583581037743833088", name: "twitter" }));
    }
    const roblox = socialValue("profile-roblox");
    if (roblox) {
        socialButtons.push(new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setURL(`https://www.roblox.com/users/profile?username=${encodeURIComponent(roblox)}`)
            .setEmoji({ id: "1583581040499232901", name: "roblox" }));
    }
    const youtube = socialValue("profile-youtube");
    if (youtube) {
        socialButtons.push(new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setURL(youtube.startsWith("@") ? `https://www.youtube.com/${youtube}` : `https://www.youtube.com/@${youtube}`)
            .setEmoji({ id: "1583581380535787620", name: "youtube" }));
    }
    if (socialButtons.length > 0) {
        container.addActionRowComponents(new ActionRowBuilder().addComponents(socialButtons.slice(0, 5)));
    }

    const row = new ActionRowBuilder();
    const button = new ButtonBuilder()
        .setLabel(`User:${profile.username}`.slice(0, 80))
        .setStyle(ButtonStyle.Link)
        .setURL(`${profile.profileUrl}?utm_source=${encodeURIComponent(getBotName())}`);
    if (wikiConfig.emoji) button.setEmoji(wikiConfig.emoji);
    row.addComponents(button);
    if (Number.isFinite(profile.editCount)) {
        row.addComponents(new ButtonBuilder()
            .setLabel(`${profile.editCount.toLocaleString('en-US')} edits`.slice(0, 80))
            .setStyle(ButtonStyle.Link)
            .setURL(`${profile.contribsUrl}?utm_source=${encodeURIComponent(getBotName())}`));
    }
    container.addActionRowComponents(row);
    return container;
}

async function handleUserRequest(wikiConfig, rawPageName, messageOrInteraction, botMessageToEdit = null, buttonEmoji = null) {
    // only intercept the special page while contribution scores are enabled;
    // otherwise it's handled like any other page.
    if (String(rawPageName).trim().toLowerCase() === "special:contributionscores" && isContribScoreEnabled(messageOrInteraction.guildId)) {
        return await handleContribScoresRequest(messageOrInteraction, {
            toggleContribScore: isContribScoreEnabled(messageOrInteraction.guildId),
            emoji: getContribsEmoji(messageOrInteraction.guildId),
            WIKIS: getServerWikis(messageOrInteraction.guildId),            buildPageEmbed,
            botToAuthorMap,
            pruneMap,
            MessageFlags,
            wikiConfig
        });
    }

    const explicitPrefix = String(rawPageName).match(/^([A-Za-z][A-Za-z0-9_-]*):(.+)$/s);
    const explicitWiki = explicitPrefix && Object.values(WIKIS).find(wiki =>
        wiki.prefix?.toLowerCase() === explicitPrefix[1].toLowerCase()
    );

    if (explicitWiki) {
        // keep config.js prefixes ahead of the interwiki map, including for
        // callers such as slash commands that bypass initialise.js.
        wikiConfig = explicitWiki;
        rawPageName = explicitPrefix[2].trim();
    } else {
        // namespace links are also valid page names. check the configured wiki
        // first so [[File:...]] and [[User:...]] don't trigger a slow
        // interwiki lookup when the local page exists.
        const localPageName = String(rawPageName).split('#', 1)[0].trim();
        const localPage = await getPageData(localPageName, wikiConfig, { allowSearch: false });

        if (!localPage) {
            const interwikiPage = canUseInterwiki(messageOrInteraction)
                ? await resolveInterwikiPage(rawPageName, wikiConfig)
                : null;
            if (interwikiPage) {
                wikiConfig = interwikiPage.wikiConfig;
                rawPageName = interwikiPage.pageName;
            }
        }
    }

    if (rawPageName.toLowerCase().startsWith("file:")) {
        return await handleFileRequest(wikiConfig, rawPageName.slice(5).trim(), messageOrInteraction);
    }

    const isInteraction = (interaction) => interaction && (interaction.editReply || interaction.followUp);

    const send = async (payload) => {
        if (botMessageToEdit) {
            try {
                return await botMessageToEdit.edit(payload);
            } catch (err) {
                console.warn("Failed to edit message, sending new one instead:", err.message);
            }
        }
        if (isInteraction(messageOrInteraction)) {
            if (messageOrInteraction.replied) {
                return messageOrInteraction.followUp(payload);
            }
            if (messageOrInteraction.deferred) {
                if (payload.ephemeral) {
                    return messageOrInteraction.followUp(payload);
                }
                return messageOrInteraction.editReply(payload);
            }
            return messageOrInteraction.reply(payload);
        } else if (typeof messageOrInteraction.reply === 'function') {
            return messageOrInteraction.reply(payload);
        } else if (messageOrInteraction.channel && typeof messageOrInteraction.channel.send === 'function') {
            return messageOrInteraction.channel.send(payload);
        }
    };

    const smartReply = async (payload) => {
        try {
            return await send(payload);
        } catch (error) {
            if (!isInvalidEmojiError(error) || !payload?.components) throw error;
            // remember the rejected emoji and retry without any emoji.
            if (wikiConfig.emoji) invalidEmojis.add(String(wikiConfig.emoji));
            if (buttonEmoji) invalidEmojis.add(String(buttonEmoji));
            console.warn("Discord rejected an emoji in the components, retrying without emojis.");
            return send({ ...payload, components: withoutEmojis(payload.components) });
        }
    };

    const contextMessage = messageOrInteraction;
    let typingInterval;
    let typingTimeout;
    if (!isInteraction(messageOrInteraction) && !botMessageToEdit && contextMessage.channel?.sendTyping) {
        messageOrInteraction.channel.sendTyping().catch(() => {});
        typingInterval = setInterval(() => messageOrInteraction.channel.sendTyping().catch(() => {}), 8000);
        typingTimeout = setTimeout(() => {
            if (typingInterval) {
                clearInterval(typingInterval);
                typingInterval = null;
            }
        }, 30000);
    }

    try {
        const userMatch = String(rawPageName).match(/^(?:User\s*:\s*|@)(.+)$/i);
        // [[User:Name]] shows the user profile, but [[User:Name/subpage]] is a
        // page in the user namespace and must go through the page lookup.
        if (userMatch && !userMatch[1].includes("/")) {
            const username = userMatch[1].trim();
            const profile = await getUserProfile(username, wikiConfig, getUserLookupConfig(messageOrInteraction.guildId));
            if (!profile) {
                return await smartReply({ content: `User "${username}" not found on [${getWikiDisplayName(wikiConfig)}](<${wikiConfig.baseUrl}>).`, components: [], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
            }
            const discordId = await resolveDiscordUserId(messageOrInteraction, profile.discordUsername);
            const container = buildUserEmbed(profile, wikiConfig, discordId);
            // the heading may mention the user, so never allow pings.
            return await smartReply({ content: "", components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
        }

        const requestedPageName = String(rawPageName).trim().toLowerCase();
        // match the prefix case-insensitively but keep the category's case.
        const randomInCategory = String(rawPageName).trim().match(/^special:randomincategory\/(.+)$/i);
        if (randomInCategory) {
            const category = randomInCategory[1].trim().replace(/_/g, " ");
            const member = await getRandomCategoryMember(category, wikiConfig);
            if (!member) {
                return await smartReply({ content: `No pages found in that category on [${getWikiDisplayName(wikiConfig)}](<${wikiConfig.baseUrl}>).`, components: [], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
            }
            rawPageName = member;
        } else if (requestedPageName === "special:randomredirect") {
            const redirectTitle = await getRandomPage(wikiConfig, { redirect: true });
            if (!redirectTitle) {
                return await smartReply({ content: `Unable to find a random redirect on [${getWikiDisplayName(wikiConfig)}](<${wikiConfig.baseUrl}>).`, components: [], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
            }
            rawPageName = redirectTitle;
        } else if (requestedPageName === "special:random" || requestedPageName === "special:randomrootpage") {
            const randomTitle = requestedPageName === "special:randomrootpage"
                ? await getRandomRootPage(wikiConfig)
                : await getRandomPage(wikiConfig);
            if (!randomTitle) {
                const pageType = requestedPageName === "special:randomrootpage" ? "random root page" : "random page";
                return await smartReply({ content: `Unable to find a ${pageType} on [${getWikiDisplayName(wikiConfig)}](<${wikiConfig.baseUrl}>).`, components: [], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
            }
            rawPageName = randomTitle;
        }

        let sectionName = null;

        if (rawPageName.includes("#")) {
            const [page, section] = rawPageName.split("#");
            rawPageName = page.trim();
            sectionName = section.trim();
        }

        let content = null;
        let displayTitle = null;
        let gallery = null;
        let imageUrl = null;
        let imageSvgUrl = null;
        let canonical = null;

        if (sectionName) {
            canonical = await findCanonicalTitle(rawPageName, wikiConfig);
            if (canonical) {
                const sectionData = await getSectionContent(canonical, sectionName, wikiConfig);
                if (sectionData) {
                    content = sectionData.content;
                    displayTitle = `${canonical} § ${sectionData.displayTitle}`;
                    gallery = sectionData.gallery;
                } else {
                    content = "No content available.";
                    displayTitle = `${canonical}#${sectionName}`;
                }

                const pageData = await getPageData(canonical, wikiConfig);
                imageUrl = pageData?.imageUrl;
                imageSvgUrl = pageData?.imageSvgUrl;
            }
        } else {
            const pageData = await getPageData(rawPageName, wikiConfig);
            if (pageData) {
                canonical = pageData.canonical;
                content = linkIntroductionPageName(pageData.extract, pageData.canonical, wikiConfig);
                imageUrl = pageData.imageUrl;
                imageSvgUrl = pageData.imageSvgUrl;
                displayTitle = canonical;
            }
        }

        if (canonical) {
            if (!content) {
                content = "No content available.";
            }

            const image = await resolvePageImage(imageUrl, imageSvgUrl);
            const embedContent = truncateContentToParagraphs(content).replace(/\\n/g, "\n");
            const container = buildPageEmbed(displayTitle, embedContent, image.url, wikiConfig, gallery, buttonEmoji);

            return await smartReply({
                content: "",
                components: [container],
                ...(image.files.length > 0 ? { files: image.files } : {}),
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: { repliedUser: false },
            });
        } else {
            const response = await smartReply({ content: `Page "${rawPageName}" not found on [${getWikiDisplayName(wikiConfig)}](<${wikiConfig.baseUrl}>).`, components: [], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] }});
            if (!isInteraction(messageOrInteraction) && response?.delete) {
                const deleteTimeout = setTimeout(() => response.delete().catch(() => {}), NOT_FOUND_DELETE_MS);
                deleteTimeout.unref?.();
            }
            return response;
        }

    } catch (err) {
        console.error("Error handling request:", err);
        const errorMsg = { content: "An error occurred while processing your request.", flags: MessageFlags.Ephemeral };
        if (isInteraction(messageOrInteraction)) {
            if (err?.code === 10062) {
                console.error("Failed to send request error: interaction expired or was already acknowledged.");
                return;
            }
            if (messageOrInteraction.replied) {
                await messageOrInteraction.followUp(errorMsg).catch(() => {});
            } else if (messageOrInteraction.deferred) {
                await messageOrInteraction.editReply(errorMsg).catch(() => {});
            } else {
                await messageOrInteraction.reply(errorMsg).catch(() => {});
            }
        } else {
            await messageOrInteraction.reply(errorMsg).catch(() => {});
        }
    } finally {
        if (typingInterval) clearInterval(typingInterval);
        if (typingTimeout) clearTimeout(typingTimeout);
    }
}

async function handleInteraction(interaction) {
    if (await handleAdminInteraction(interaction)) return;
    if (await handleUploadInteraction(interaction)) return;

    if (interaction.isCommand() && interaction.inGuild() && !getServerCommandEnabled(interaction.guildId, interaction.commandName)) {
        return interaction.reply({ content: 'This command is currently disabled in this server.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }

    if (interaction.isCommand()) {
        const requestedWiki = getRequestedWikiOption(interaction);
        if (requestedWiki && !isWikiEnabled(interaction.guildId, requestedWiki)) {
            return interaction.reply({
                content: `The **${getServerWiki(interaction.guildId, requestedWiki)?.name || requestedWiki}** wiki is not enabled in this server.`,
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }
    }

    // /game select: game:place:<universeId>:<placeId>; picking a place shows it.
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('game:place:')) {
        const [, , universeId, placeId] = interaction.customId.split(':');
        const selectedPlaceId = interaction.values[0];
        if (!/^\d+$/.test(universeId || '') || !/^\d+$/.test(placeId || '') || !/^\d+$/.test(selectedPlaceId || '')) return;
        // only the user who ran /game may change the card.
        const authorId = botToAuthorMap.get(interaction.message?.id);
        if (authorId && interaction.user.id !== authorId) {
            return interaction.reply({ content: "You don't have permission to do this action", flags: MessageFlags.Ephemeral }).catch(() => {});
        }
        try {
            await interaction.deferUpdate();
            const [places, iconUrl] = await Promise.all([
                fetchUniversePlaces(universeId),
                fetchPlaceIcon(selectedPlaceId)
            ]);
            const place = places.find(candidate => String(candidate.id) === selectedPlaceId);
            if (!place) {
                return await interaction.followUp({ content: 'That place is no longer available.', flags: MessageFlags.Ephemeral }).catch(() => {});
            }
            return await interaction.editReply(buildPlaceDetailsMessage({ universeId, placeId, place, places, iconUrl }));
        } catch (err) {
            return sendInteractionError(interaction, err, 'game select');
        }
    }

    // /game back button: game:back:<placeId>
    if (interaction.isButton() && interaction.customId.startsWith('game:back:')) {
        const placeId = interaction.customId.split(':')[2];
        if (!/^\d+$/.test(placeId || '')) return;
        // only the user who ran /game may change the card.
        const authorId = botToAuthorMap.get(interaction.message?.id);
        if (authorId && interaction.user.id !== authorId) {
            return interaction.reply({ content: "You don't have permission to do this action", flags: MessageFlags.Ephemeral }).catch(() => {});
        }
        try {
            await interaction.deferUpdate();
            const game = await fetchRobloxGame(placeId);
            if (game.error) {
                return await interaction.followUp({ content: 'That game is no longer available.', flags: MessageFlags.Ephemeral }).catch(() => {});
            }
            return await interaction.editReply(buildGameMessage(game));
        } catch (err) {
            return sendInteractionError(interaction, err, 'game button');
        }
    }

    if (interaction.isButton() && interaction.customId === 'contribs:help') {
        const emojiId = getContribsEmoji(interaction.guildId);
        return interaction.reply({
            content: `In contribution score lists, ${emojiId ? `<:playerpoint:${emojiId}> ` : ""}is the score: \`unique pages edited + 2 × √(total edits − unique pages edited)\`. ✏️ is the number of edits (revisions) counted for the selected period.`,
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    if (interaction.isAutocomplete()) {
        const focused = interaction.options.getFocused(true);

        // every command with a wiki option autocompletes the enabled wiki names.
        if (focused.name === 'wiki') {
            const prefix = String(focused.value || '').toLowerCase();
            const choices = getEnabledWikiKeys(interaction.guildId)
                .map(key => ({ name: getServerWiki(interaction.guildId, key)?.name || key, value: key }))
                .filter(choice => choice.name.toLowerCase().includes(prefix) || choice.value.includes(prefix))
                .slice(0, 25);
            return interaction.respond(choices).catch(() => {});
        }

        // in dms the wiki is a URL option; suggest known hosts (any URL works).
        if (focused.name === 'url') {
            const prefix = String(focused.value || '').toLowerCase().replace(/^https?:\/\//, '');
            const choices = WIKI_URL_SUGGESTIONS
                .filter(host => host.includes(prefix))
                .slice(0, 25)
                .map(host => ({ name: host, value: host }));
            return interaction.respond(choices).catch(() => {});
        }

        // /random category autocomplete lists categories that have members.
        if (focused.name === 'category') {
            const wikiConfig = resolveWikiConfig(interaction, true);
            if (!wikiConfig) return interaction.respond([]).catch(() => {});
            return interaction.respond(await getCategoryChoices(wikiConfig, focused.value)).catch(() => {});
        }

        if (interaction.commandName === 'cosmetic') {
            const focusedOption = interaction.options.getFocused(true);
            if (focusedOption.name !== 'name') return interaction.respond([]).catch(() => {});
            const choices = await getOutfitChoices(focusedOption.value, getCosmeticWikiConfig(interaction.guildId));
            return interaction.respond(choices.slice(0, 25)).catch(() => {});
        }

        if (interaction.commandName === 'parse' || interaction.commandName === 'wiki' || interaction.commandName === 'user') {
            const focusedOption = interaction.options.getFocused(true);
            const wikiConfig = resolveWikiConfig(interaction);

            if (!wikiConfig) {
                return interaction.respond([]).catch(() => {});
            }

            if (focusedOption.name === 'section') {
                const pageName = interaction.options.getString('page');
                return interaction.respond(await getSectionChoices(pageName, focusedOption.value, wikiConfig)).catch(() => {});
            }
            const listType = (focusedOption.name === 'page') ? 'allpages'
                : (focusedOption.name === 'file' ? 'allimages'
                : (focusedOption.name === 'username' ? 'allusers' : null));
            if (!listType) return interaction.respond([]).catch(() => {});

            const choices = await getAutocompleteChoices(wikiConfig, listType, focusedOption.value);
            return interaction.respond(choices).catch(err => console.error(`Failed to respond to ${focusedOption.name} autocomplete:`, err));
        }
        return;
    }

    if (!interaction.isCommand()) return;

    // Public export of the server's saved configuration (same code as the panel).
    if (interaction.commandName === 'config') {
        const subCommand = interaction.options.getSubcommand();
        if (subCommand === 'export') {
            const saved = getSavedConfig(interaction.guildId);
            if (!interaction.guild) {
                return interaction.reply({ content: "This only works in a server.", flags: MessageFlags.Ephemeral }).catch(() => {});
            }
            if (Object.keys(saved).length === 0) {
                return interaction.reply({ content: "Nothing to export yet: change a setting with /panel first.", flags: MessageFlags.Ephemeral }).catch(() => {});
            }
            // Same section picker as the panel's Export button.
            const modal = buildModal("export", interaction.guild, { origin: "command" });
            return interaction.showModal(modal).catch(error => {
                console.warn("Failed to show the export modal:", error.message);
            });
        }
        return;
    }

    if (interaction.commandName === 'contribs') {
        try {
            const category = interaction.options.getString('category') || '7';
            await handleContribScoresRequest(interaction, { toggleContribScore: isContribScoreEnabled(interaction.guildId), emoji: getContribsEmoji(interaction.guildId), WIKIS: getServerWikis(interaction.guildId), buildPageEmbed, botToAuthorMap, pruneMap, MessageFlags, category, wikiConfig: resolveWikiConfig(interaction) });
            return;
        } catch (err) {
            return sendInteractionError(interaction, err, 'contribs');
        }
    } else if (interaction.commandName === 'speedrun') {
        try {
            const subCommand = interaction.options.getSubcommand();

            if (!isSpeedrunGameEnabled(interaction.guildId, subCommand)) {
                return interaction.reply({
                    content: "That speedrun game is disabled in this server.",
                    flags: MessageFlags.Ephemeral
                }).catch(() => {});
            }

            let response;
            if (subCommand === 'sb64') {
                const categoryId = interaction.options.getString('category');
                const character = interaction.options.getString('character') || SB64_DEFAULTS.CHARACTER; // default to both
                const glitches = interaction.options.getBoolean('glitches');

                const variables = {};
                variables[SB64_VARIABLES.CHARACTER] = character;
                variables[SB64_VARIABLES.GLITCHES] = glitches ? SB64_DEFAULTS.GLITCHES_ON : SB64_DEFAULTS.GLITCHES_OFF; // true = glitches, false/null = glitchless

                response = await handleSpeedrunRequest(interaction, 'sb64', categoryId, null, variables);
            } else if (subCommand === 'sr') {
                const filter = interaction.options.getString('filter');
                const version = interaction.options.getString('version');
                let levelId = interaction.options.getString('level');
                const events = interaction.options.getString('events') || SR_DEFAULTS.EVENTS; // default to no events

                const variables = {};
                variables[SR_VARIABLES.EVENTS] = events;

                let categoryId;
                if (filter === 'individual_map') {
                    if (!levelId) {
                        return interaction.reply({ content: 'You must select a level when using the "Individual map" filter.', flags: MessageFlags.Ephemeral });
                    }
                    if (version === 'v13') {
                        categoryId = SR_CATEGORY_IDS.INDIVIDUAL_LEVELS_V13;
                    } else if (version === 'v12') {
                        categoryId = SR_CATEGORY_IDS.INDIVIDUAL_LEVELS_V12;
                    } else if (version === 'v10') {
                        categoryId = SR_CATEGORY_IDS.INDIVIDUAL_LEVELS_V10;
                    }
                } else {
                    // full game or full game with lobby
                    categoryId = SR_CATEGORY_IDS.ALL_MAPS;
                    levelId = null; // ensure levelId is cleared for full-game categories

                    if (filter === 'full_game_lobby') {
                        variables[SR_VARIABLES.VERSIONS] = SR_DEFAULTS.VERSION_LOBBY;
                    } else {
                        if (version === 'v13') {
                            variables[SR_VARIABLES.VERSIONS] = SR_DEFAULTS.VERSION_V13;
                        } else if (version === 'v12') {
                            variables[SR_VARIABLES.VERSIONS] = SR_DEFAULTS.VERSION_V12;
                        } else if (version === 'v10') {
                            variables[SR_VARIABLES.VERSIONS] = SR_DEFAULTS.VERSION_V11; // map V10 to V11 for full game
                        }
                    }
                }

                response = await handleSpeedrunRequest(interaction, 'sr', categoryId, levelId, variables);
            } else if (subCommand === 'abj') {
                const categoryId = interaction.options.getString('category');
                response = await handleSpeedrunRequest(interaction, 'abj', categoryId);
            } else if (subCommand === 'utg') {
                const categoryId = interaction.options.getString('category');
                const subcategoryId = interaction.options.getString('subcategory');
                const variables = (subcategoryId && categoryId === 'w2077y8k')
                    ? { [UTG_VARIABLES.SUB_CATEGORY]: subcategoryId }
                    : {};
                response = await handleSpeedrunRequest(interaction, 'utg', categoryId, null, variables);
            } else if (subCommand === 'ufg') {
                const categoryId = interaction.options.getString('category');
                response = await handleSpeedrunRequest(interaction, 'ufg', categoryId);
            } else {
                return interaction.reply({ content: 'Unknown subcommand.', flags: MessageFlags.Ephemeral }).catch(() => {});
            }

            if (response && response.id) {
                botToAuthorMap.set(response.id, interaction.user.id);
                pruneMap(botToAuthorMap);
            }
        } catch (err) {
            return sendInteractionError(interaction, err, 'speedrun');
        }
    } else if (interaction.commandName === 'cosmetic') {
        try {
            if (interaction.guildId !== COSMETIC.guildId) {
                return interaction.reply({ content: 'This command is not available in this server.', flags: MessageFlags.Ephemeral }).catch(() => {});
            }
            const subCommand = interaction.options.getSubcommand();
            if (subCommand !== 'outfit') {
                return interaction.reply({ content: 'Unknown cosmetic type.', flags: MessageFlags.Ephemeral }).catch(() => {});
            }
            if (!interaction.deferred && !interaction.replied) await interaction.deferReply(getEphemeralReplyOptions(interaction));

            const name = interaction.options.getString('name');
            const game = interaction.options.getString('game');
            const wikiConfig = getCosmeticWikiConfig(interaction.guildId);
            if (!wikiConfig) {
                return interaction.editReply({ content: "No wiki is configured for cosmetics in this server.", components: [] }).catch(() => {});
            }
            const outfit = await findOutfit(name, game, wikiConfig);
            if (!outfit) {
                return interaction.editReply({ content: `Outfit "${name}" not found.`, components: [] }).catch(() => {});
            }
            const container = await buildOutfitResponse(outfit, wikiConfig);
            const response = await interaction.editReply({
                content: "",
                components: [container],
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: { parse: [] }
            });
            if (response && response.id) {
                botToAuthorMap.set(response.id, interaction.user.id);
                pruneMap(botToAuthorMap);
            }
        } catch (err) {
            return sendInteractionError(interaction, err, 'cosmetic');
        }
    } else if (interaction.commandName === 'game') {
        const input = interaction.options.getString('game');
        if (!parsePlaceId(input)) {
            return interaction.reply({ content: 'Give me a Roblox game link or a place ID, e.g. `16732694052`.', flags: MessageFlags.Ephemeral }).catch(() => {});
        }
        try {
            if (!interaction.deferred && !interaction.replied) await interaction.deferReply();
            const game = await fetchRobloxGame(input);
            if (game.error) {
                return interaction.editReply({ content: `No Roblox game found for place ID \`${game.placeId}\`.`, components: [] }).catch(() => {});
            }
            const response = await interaction.editReply(buildGameMessage(game));
            if (response && response.id) {
                botToAuthorMap.set(response.id, interaction.user.id);
                pruneMap(botToAuthorMap);
            }
        } catch (err) {
            return sendInteractionError(interaction, err, 'game');
        }
    } else if (interaction.commandName === 'wiki') {
        const wikiConfig = resolveWikiConfig(interaction);

        if (!wikiConfig) {
            await interaction.reply({ content: 'Unknown wiki selection.', ephemeral: true }).catch(() => {});
            return;
        }

        try {
            if (!interaction.deferred && !interaction.replied) await interaction.deferReply(getEphemeralReplyOptions(interaction));

            // just the wiki link, per user request
            const response = await interaction.editReply({
                content: wikiConfig.baseUrl
            });

            if (response && response.id) {
                botToAuthorMap.set(response.id, interaction.user.id);
                pruneMap(botToAuthorMap);
            }
        } catch (err) {
            console.error(`Error executing wiki command:`, err);
            const errorMsg = { content: "An error occurred while executing the command.", ephemeral: true };
            if (interaction.replied) {
                await interaction.followUp(errorMsg).catch(() => {});
            } else if (interaction.deferred) {
                await interaction.editReply({ content: errorMsg.content }).catch(() => {});
            } else {
                await interaction.reply(errorMsg).catch(() => {});
            }
        }
    } else if (interaction.commandName === 'user' || interaction.commandName === 'random') {
        const wikiConfig = resolveWikiConfig(interaction, true);
        if (!wikiConfig) {
            await interaction.reply({ content: 'Unknown wiki selection.', ephemeral: true }).catch(() => {});
            return;
        }
        try {
            if (!interaction.deferred && !interaction.replied) await interaction.deferReply(getEphemeralReplyOptions(interaction));
            const pageName = interaction.commandName === 'user'
                ? `User:${interaction.options.getString('username')}`
                : interaction.options.getString('category')
                    ? `Special:RandomInCategory/${interaction.options.getString('category')}`
                    : interaction.options.getBoolean('redirect') === true
                        ? 'Special:RandomRedirect'
                        : interaction.options.getBoolean('rootpage') ? 'Special:RandomRootPage' : 'Special:Random';
            const response = await handleUserRequest(wikiConfig, pageName, interaction, null, interaction.commandName === 'random' ? '🎲' : null);
            if (response && response.id) {
                botToAuthorMap.set(response.id, interaction.user.id);
                pruneMap(botToAuthorMap);
            }
        } catch (err) {
            return sendInteractionError(interaction, err, interaction.commandName);
        }
    } else if (interaction.commandName === 'parse') {
        const subCommand = interaction.options.getSubcommand();
        const wikiConfig = resolveWikiConfig(interaction);

        if (!wikiConfig) {
            await interaction.reply({ content: 'Unknown wiki selection.', ephemeral: true }).catch(() => {});
            return;
        }

        try {
            if (!interaction.deferred && !interaction.replied) await interaction.deferReply(getEphemeralReplyOptions(interaction));

            let response;
            if (subCommand === 'page') {
                const pageName = interaction.options.getString('page');
                const section = interaction.options.getString('section');
                response = await handleUserRequest(wikiConfig, section ? `${pageName}#${section}` : pageName, interaction);
            } else if (subCommand === 'file') {
                const fileName = interaction.options.getString('file');
                response = await handleFileRequest(wikiConfig, fileName, interaction);
            }

            if (response && response.id) {
                botToAuthorMap.set(response.id, interaction.user.id);
                pruneMap(botToAuthorMap);
            }
        } catch (err) {
            console.error(`Error executing parse command:`, err);
            const errorMsg = { content: "An error occurred while executing the command.", ephemeral: true };
            if (interaction.replied) {
                await interaction.followUp(errorMsg).catch(() => {});
            } else if (interaction.deferred) {
                await interaction.editReply({ content: errorMsg.content }).catch(() => {});
            } else {
                await interaction.reply(errorMsg).catch(() => {});
            }
        }
    }
}

module.exports = {
    handleInteraction,
    handleUserRequest,
    buildPageEmbed,
    buildUserEmbed,
    handleMultiplePageRequests,
    responseMap,
    botToAuthorMap,
    pruneMap
};

