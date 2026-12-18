const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelSelectMenuBuilder,
    CheckboxBuilder,
    CheckboxGroupBuilder,
    CheckboxGroupOptionBuilder,
    ContainerBuilder,
    FileUploadBuilder,
    LabelBuilder,
    MessageFlags,
    ModalBuilder,
    PermissionFlagsBits,
    RoleSelectMenuBuilder,
    SectionBuilder,
    StringSelectMenuBuilder,
    TextDisplayBuilder,
    TextInputBuilder,
    TextInputStyle,
    UserSelectMenuBuilder
} = require("discord.js");
const crypto = require("crypto");
const { WIKIS, COMMANDS, FEATURES } = require("../config.js");
const {
    setServerOverrides,
    resetServerOverrides,
    getServerCommandEnabled,
    getServerFeature,
    isSpeedrunGameEnabled,
    getEnabledWikiKeys,
    getDefaultWikiKey,
    getServerWiki,
    getServerProfile,
    getServerWikis,
    resolveWikiKey,
    getServerWikiMap,
    getWatcherChannel,
    getUploadConfig,
    getTrackerConfig,
    getEventTrackerConfig,
    getWatcherInterval,
    getTalkWikis,
    getDeletionWiki,
    getInterwikiRoles,
    getInterwikiUsers,
    getUserLookupConfig,
    setCustomWiki,
    removeWiki,
    getRemovedWikiKeys,
    setWikiMap,
    getCustomWikis,
    getServerConfig,
    getSavedConfig,
    isServerConfigured,
    isCommandAvailableInServer,
    isFeatureAvailableInServer,
    isAdminUser,
    applyServerProfile
} = require("../functions/serverConfig.js");
const { exportConfig, importConfig } = require("../functions/configTransfer.js");
const { syncGuildCommands, COMMAND_DESCRIPTIONS } = require("./commands.js");
const { getVersion } = require("./version.js");
const { getBotUserAgent } = require("./name.js");
const { getWikiUserGroups } = require("../functions/user.js");

const EDIT_PREFIX = "admin:edit:";
const MODAL_PREFIX = "admin:modal:";
const RESET_ID = "admin:reset";
const EXPORT_ID = "admin:export";
const BACK_ID = "admin:back";
const CONFIG_SELECT = "admin:select:config";
const MISC_SELECT = "admin:select:misc";

// each opened modal gets a unique nonce, bound to the server it was built for,
// so a submission from another server (or an old form) can never be applied.
const issuedModals = new Map();
const MODAL_TTL_MS = 15 * 60 * 1000;

function createModalId(type, guildId, origin = "component") {
    const nonce = crypto.randomBytes(3).toString("hex");
    const now = Date.now();
    for (const [key, value] of issuedModals) {
        if (now - value.at > MODAL_TTL_MS) issuedModals.delete(key);
    }
    issuedModals.set(nonce, { type, guildId: String(guildId || ""), origin, at: now });
    return `${MODAL_PREFIX}${type}:${nonce}`;
}

// prefilled JSON for the add wiki modal. the example entry is dropped when it
// is submitted unchanged.
const ADD_WIKI_TEMPLATE = {
    "example-wiki": {
        name: "Example Wiki",
        baseUrl: "https://example.com",
        prefix: "example"
    }
};

// the field is shown without quote characters or URL schemes; they are
// restored when parsed.
function formatLooseJson(value) {
    return JSON.stringify(value, null, 2)
        .replace(/"([A-Za-z0-9_$-]+)":/g, "$1:")
        .replace(/: "([^"\\]*)"/g, ": $1")
        .replace(/(:\s*)https?:\/\//g, "$1");
}

// the field shows the entries without the outer braces; the parser adds them.
function stripOuterBraces(text) {
    const trimmed = String(text).trim();
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return trimmed;
    return trimmed.slice(1, -1).replace(/^\s*\n/, "").replace(/\n\s*$/, "").trim();
}

const ADD_WIKI_PREFILL = stripOuterBraces(formatLooseJson(ADD_WIKI_TEMPLATE));

const isHttpUrl = value => typeof value === "string" && /^https?:\/\/\S+$/i.test(value);

// shown in the wiki map editor when there's nothing to edit yet. it is
// ignored when submitted unchanged.
const PLACEHOLDER_WIKI_MAP = { "000000000000000000": "Wiki Name" };
// shown inside the event tracker's advanced layout so the distribution shape is clear.
const PLACEHOLDER_DISTRIBUTION = { channelId: ["universeId"] };

// setTimeout can't handle delays above 2^31-1 ms.
const MAX_INTERVAL_MINUTES = Math.floor((2 ** 31 - 1) / 60000);

// sections offered by the export config modal.
const EXPORT_SECTIONS = {
    wikis: { label: "Wikis", description: "Enabled wikis, default wiki and wiki map", keys: ["wikis", "defaultWiki", "wikiMap"] },
    customWikis: { label: "Custom wikis", description: "Presets added or removed with /admin", keys: ["customWikis", "removedWikis"] },
    commands: { label: "Commands", description: "Per-command toggles", keys: ["commands"] },
    features: { label: "Features", description: "Background feature toggles", keys: ["features"] },
    speedrun: { label: "Speedrun", description: "Games and button emoji", keys: ["speedrunGames", "speedrunEmoji"] },
    profile: { label: "Profile & permissions", description: "Nickname, bio, images, user lookup and interwiki access", keys: ["name", "bio", "pfp", "banner", "excludeImplicitGroups", "hiddenGroups", "interwikiRoles", "interwikiUsers"] },
    upload: { label: "Upload", description: "Upload limits and expiry", keys: ["upload"] },
    tracker: { label: "Tracker", description: "Tracker settings and event tracker", keys: ["tracker", "eventTracker", "trackerRoleId"] },
    watchers: { label: "Watchers", description: "Deletion and talk page channels", keys: ["deletionChannelId", "talkChannelId", "deletionCheckIntervalMs", "talkCheckIntervalMs", "talkWikis", "deletionWiki"] },
    cosmetic: { label: "Cosmetic & contribs", description: "Cosmetic wiki and contribs score emoji", keys: ["cosmeticWiki", "contribsEmoji"] }
};

// short explanations for the features checkbox group.
const FEATURE_LABELS = {
    inlineText: "Inline text",
    visitTracker: "Visit tracker",
    updateTracker: "Update tracker",
    eventTracker: "Event tracker",
    discordEvents: "Create Discord events for new game events",
    contributionScores: "Contribution score leaderboard",
    deletionWatch: "Deletion watcher",
    talkWatch: "Talk page watcher",
    uploads: "Uploads"
};

const FEATURE_DESCRIPTIONS = {
    inlineText: "Reply to [[Page]] and {{Template}} messages",
    visitTracker: "Post Roblox visit milestones",
    updateTracker: "Post game update announcements",
    eventTracker: "Post Roblox experience events",
    discordEvents: "Mirror Roblox events as Discord scheduled events",
    contributionScores: "View wiki contribution scores. Requires ContributionScores extension.",
    deletionWatch: "Post new pages in the deletion category",
    talkWatch: "Mirror new talk page topics",
    uploads: "Allow files to be uploaded with /upload"
};

// display order, with updateTracker right after visitTracker.
const FEATURE_ORDER = [
    "inlineText", "visitTracker", "updateTracker", "eventTracker",
    "discordEvents", "contributionScores", "deletionWatch", "talkWatch", "uploads"
];

// admin itself is always available, so it's not a toggle.
const TOGGLEABLE_COMMANDS = Object.keys(COMMANDS).filter(name => name !== "panel" && name !== "setup");

// server-locked entries are only listed where they can actually run.
function getAvailableCommands(guildId) {
    return TOGGLEABLE_COMMANDS.filter(name => isCommandAvailableInServer(guildId, name));
}

// the commands modal lists every available command. /speedrun is included even
// while disabled (unchecked), so it can be enabled again; only its separate
// preset controls are hidden while it's off.
function getModalCommands(guildId) {
    return getAvailableCommands(guildId)
        .filter(name => name !== "upload" || getServerFeature(guildId, "uploads"))
        .filter(name => name !== "contribs" || getServerFeature(guildId, "contributionScores"));
}

function getAvailableFeatures(guildId) {
    // updateTracker exists even when config.js doesn't list it.
    const names = [...new Set([...FEATURE_ORDER, ...Object.keys(FEATURES)])];
    return names.filter(name => isFeatureAvailableInServer(guildId, name));
}

function hasAdminAccess(interaction) {
    // same rule as the /admin command: Manage Server or the allowlist.
    return Boolean(
        interaction.inGuild?.() &&
        (interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild) || isAdminUser(interaction.user.id))
    );
}

function buildPanel(guild, note = null) {
    const savedProfile = getServerProfile(guild.id);
    const member = guild.members?.me;
    // fall back to what discord already has when the data file lost it.
    const profile = {
        ...savedProfile,
        name: savedProfile.name || member?.nickname || "",
        pfp: savedProfile.pfp || (typeof member?.avatarURL === "function" ? member.avatarURL({ size: 256 }) : "") || "",
        banner: savedProfile.banner || (typeof member?.bannerURL === "function" ? member.bannerURL({ size: 1024 }) : "") || ""
    };
    const enabledWikis = getEnabledWikiKeys(guild.id);
    const defaultWiki = getDefaultWikiKey(guild.id);
    const catalogue = getServerWikis(guild.id);
    const wikiMap = getServerWikiMap(guild.id);

    const commandLines = getAvailableCommands(guild.id)
        .filter(name => getServerCommandEnabled(guild.id, name))
        .map(name => `- \`/${name}\``)
        .join("\n");
    const featureLines = getAvailableFeatures(guild.id)
        .filter(name => getServerFeature(guild.id, name))
        .map(name => `- ${name}`)
        .join("\n");

    const container = new ContainerBuilder();
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`## /panel · ${guild.name}`)
    );
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# Updated <t:${Math.floor(Date.now() / 1000)}:R>`)
    );

    // notes (save results, export codes) go right below the heading.
    if (note) {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(note));
    }

    if (!isServerConfigured(guild.id)) {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
            "### Setup required\nThis server is not set up yet. Enable at least one wiki below (or add one) and save; the rest of the commands will then appear."
        ));
    }

    // sections are components v2 section components ("type": 9), each with a
    // text display and one button accessory.
    const section = (text, button) => new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
        .setButtonAccessory(builder => builder
            .setCustomId(`${EDIT_PREFIX}${button.id}`)
            .setLabel(button.label)
            .setStyle(button.style)
            .setEmoji(typeof button.emoji === "string" ? { name: button.emoji } : button.emoji));

    // 1. nickname (+ profile)
    container.addSectionComponents(section(
        [
            `**Nickname:** ${profile.name || "*not set*"}`,
            profile.bio ? `-# ${profile.bio}` : null
        ].filter(Boolean).join("\n"),
        { id: "profile", label: "Profile", emoji: "👤", style: ButtonStyle.Secondary }
    ));

    // 2. wikis (+ wiki map)
    container.addSectionComponents(section(
        [
            `- **Default wiki:** ${defaultWiki ? catalogue[defaultWiki]?.name : "*channel mapping / global default*"}`,
            `- **Enabled wikis:** ${enabledWikis.map(key => catalogue[key]?.name).join(", ") || "*none*"}`,
            `- **Wiki map:** ${Object.keys(wikiMap).length} channel(s)`
        ].join("\n"),
        { id: "wikiconfig", label: "Wiki configuration", emoji: "🗺️", style: ButtonStyle.Secondary }
    ));

    // 3. commands (+ commands)
    container.addSectionComponents(section(
        `**Commands:**\n${commandLines || "*none*"}`,
        { id: "commands", label: "Commands", emoji: "⌨️", style: ButtonStyle.Secondary }
    ));

    // 4. features (+ customise features)
    container.addSectionComponents(section(
        `**Features:**\n${featureLines || "*none*"}`,
        { id: "features", label: "Customise features", emoji: "🧩", style: ButtonStyle.Secondary }
    ));

    // one select for every configurable feature; picking an option opens its
    // modal. entries only appear when the feature/command is enabled here.
    const configOptions = [];
    if (getServerCommandEnabled(guild.id, "speedrun")) {
        configOptions.push({ label: "Speedrun", value: "speedrun", description: "Configure speedrun.com leaderboard settings", emoji: "⏱️" });
    }
    if (getServerCommandEnabled(guild.id, "cosmetic")) {
        configOptions.push({ label: "Cosmetic", value: "cosmetic", description: "Configure outfit lookups; for the untitled tag game wiki", emoji: "👕" });
    }
    if (getServerFeature(guild.id, "visitTracker")) {
        configOptions.push({ label: "Visit tracker", value: "tracker", description: "Visit milestones, frequency and universes", emoji: "🎮" });
    }
    if (getServerFeature(guild.id, "updateTracker")) {
        configOptions.push({ label: "Update tracker", value: "updatetracker", description: "Update announcements, pings and channels", emoji: "🔄" });
    }
    if (getServerFeature(guild.id, "eventTracker")) {
        configOptions.push({ label: "Event tracker", value: "eventtracker", description: "Configure game events tracker", emoji: "📅" });
    }
    if (getServerFeature(guild.id, "contributionScores")) {
        configOptions.push({ label: "Contribs", value: "contribs", description: "Configure the contribution score leaderboard", emoji: "📊" });
    }
    if (getServerCommandEnabled(guild.id, "upload")) {
        configOptions.push({ label: "Upload", value: "upload", description: "Configure file uploads for the DOORS Wiki", emoji: "📎" });
    }
    if (getServerFeature(guild.id, "talkWatch")) {
        configOptions.push({ label: "Talk watcher", value: "talkwatcher", description: "Configure main namespace talk page watcher for the DOORS Wiki", emoji: "💬" });
    }
    if (getServerFeature(guild.id, "deletionWatch")) {
        configOptions.push({ label: "Deletion watcher", value: "deletionwatcher", description: "Configure candidates for deletion watcher for the DOORS Wiki", emoji: "🗑️" });
    }

    if (configOptions.length > 0) {
        container.addActionRowComponents(
            new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId(CONFIG_SELECT)
                    .setPlaceholder("More features bundled here...")
                    .setMinValues(1)
                    .setMaxValues(1)
                    .setRequired(false)
                    .addOptions(configOptions.slice(0, 25).map(option => ({
                        label: option.label.slice(0, 100),
                        value: option.value,
                        description: option.description.slice(0, 100),
                        emoji: { name: option.emoji }
                    })))
            )
        );
    }

    // misc settings live in their own select.
    const miscOptions = [];
miscOptions.push({ label: "Permissions", value: "permissions", description: "Configure permissions for specific actions", emoji: "🔐" });
miscOptions.push({ label: "User lookup", value: "userlookup", description: "Configure user profile settings", emoji: "🔎" });

    if (miscOptions.length > 0) {
        container.addActionRowComponents(
            new ActionRowBuilder().addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId(MISC_SELECT)
                    .setPlaceholder("Miscellaneous bot settings...")
                    .setMinValues(1)
                    .setMaxValues(1)
                    .setRequired(false)
                    .addOptions(miscOptions.slice(0, 25).map(option => ({
                        label: option.label.slice(0, 100),
                        value: option.value,
                        description: option.description.slice(0, 100),
                        emoji: { name: option.emoji }
                    })))
            )
        );
    }

    return container;
}

function buildPanelPayload(guild, { ephemeral = true, note = null } = {}) {
    return {
        components: buildPanelComponents(guild, note),
        flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0)
    };
}

// the panel container plus a version line after it.
// the reset/import/export row always comes last, outside the container.
function buildUtilityRow() {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(RESET_ID).setLabel("Reset to config.js").setEmoji("↩️").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`${EDIT_PREFIX}import`).setLabel("Import config").setEmoji("📥").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(EXPORT_ID).setLabel("Export config").setEmoji("📤").setStyle(ButtonStyle.Secondary)
    );
}

function buildPanelComponents(guild, note = null) {
    const version = getVersion();
    const versionLine = version.full
        ? `-# Version [${version.short}](<${version.url}>)`
        : `-# Version ${version.short}`;
    return [
        buildPanel(guild, note),
        buildUtilityRow(),
        new TextDisplayBuilder().setContent(versionLine)
    ];
}

// minimal view shown by export config: heading, the code, and a back button.
function buildExportView(guild, code) {
    const container = new ContainerBuilder();
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`## /panel · ${guild.name}`)
    );
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`\`\`\`\n${code}\n\`\`\``)
    );
    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(BACK_ID).setLabel("Back").setEmoji("↩️").setStyle(ButtonStyle.Secondary)
        )
    );
    return container;
}

async function handleAdminCommand(interaction) {
    if (!interaction.inGuild()) {
        return interaction.reply({
            content: "This command can only be used in a server.",
            flags: MessageFlags.Ephemeral
        }).catch(() => { });
    }
    // either Manage Server or the ADMIN_USER_IDS allowlist grants access.
    const canManage = interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild);
    if (!canManage && !isAdminUser(interaction.user.id)) {
        return interaction.reply({
            content: "You do not have permission to use this command.",
            flags: MessageFlags.Ephemeral
        }).catch(() => { });
    }

    try {
        return await interaction.reply(buildPanelPayload(interaction.guild));
    } catch (error) {
        console.error("Failed to open the admin panel:", error);
        return interaction.reply({
            content: "Could not open the admin panel. Please try again later.",
            flags: MessageFlags.Ephemeral
        }).catch(() => { });
    }
}

function textInput({ id, value, style = TextInputStyle.Short, required = false, placeholder }) {
    const input = new TextInputBuilder()
        .setCustomId(id)
        .setStyle(style)
        .setRequired(required);
    if (value) input.setValue(String(value).slice(0, 4000));
    if (placeholder) input.setPlaceholder(placeholder);
    return input;
}

function fileUpload({ id, maxValues = 1 }) {
    return new FileUploadBuilder()
        .setCustomId(id)
        .setMinValues(0)
        .setMaxValues(maxValues)
        .setRequired(false);
}

function firstUploadedFile(fields, customId) {
    try {
        const files = fields.getUploadedFiles(customId);
        if (!files) return null;
        if (typeof files.first === "function") return files.first() || null;
        return [...files.values()][0] || null;
    } catch {
        return null;
    }
}

function countBraces(text) {
    let depth = 0;
    for (const ch of String(text)) {
        if (ch === "{" || ch === "[") depth++;
        else if (ch === "}" || ch === "]") depth--;
    }
    return depth;
}

function parseLayoutValue(text) {
    const raw = String(text).trim().replace(/,\s*$/, "");
    try {
        return { value: JSON.parse(normalizeLooseJson(raw)) };
    } catch {
        // keep placeholder-style numbers ("000") as text so they can be told
        // apart from a real 0, and keep snowflakes exact.
        if (/^0\d+$/.test(raw) || /^\d{15,}$/.test(raw)) return { value: raw };
        const num = Number(raw);
        if (raw !== "" && Number.isFinite(num)) return { value: num };
        if (raw === "true" || raw === "false") return { value: raw === "true" };
        return { error: `Could not read the value \`${raw.slice(0, 40)}\`.` };
    }
}

// parses "key: value," lines (json values may span several lines).
function parseKeyValueLayout(text) {
    const values = {};
    let pendingKey = null;
    let pendingValue = "";
    let depth = 0;

    const finish = () => {
        const parsed = parseLayoutValue(pendingValue);
        if (parsed.error) return parsed.error;
        values[pendingKey] = parsed.value;
        pendingKey = null;
        pendingValue = "";
        depth = 0;
        return null;
    };

    for (const rawLine of String(text || "").split(/\r?\n/)) {
        const line = rawLine.trim();

        if (pendingKey) {
            pendingValue += ` ${line}`;
            depth += countBraces(line);
            if (depth <= 0) {
                const error = finish();
                if (error) return { error };
            }
            continue;
        }

        if (!line || line === "{" || line === "}") continue;
        const match = line.match(/^"?([A-Za-z0-9_]+)"?\s*:\s*(.*)$/);
        if (!match) return { error: `Line \`${line.slice(0, 60)}\` must look like \`key: value,\`.` };

        pendingKey = match[1];
        pendingValue = match[2];
        depth = countBraces(pendingValue);
        if (depth <= 0) {
            const error = finish();
            if (error) return { error };
        }
    }

    if (pendingKey) {
        const error = finish();
        if (error) return { error };
    }
    return { values };
}

// layout shown in the event tracker's advanced field: saved values first, then
// the effective ones, so an empty or never-edited field is still prefilled.
// unset values use the placeholder 000 and are ignored when submitted.
function formatEventAdvanced(guildId) {
    const saved = getServerConfig(guildId).eventTracker || {};
    const effective = getEventTrackerConfig(guildId);
    const pick = (key, placeholder) => {
        if (saved[key] !== undefined && saved[key] !== null) return saved[key];
        if (effective[key] !== undefined && effective[key] !== null) return effective[key];
        return placeholder;
    };

    return [
        `lookaheadDays: ${pick("lookaheadDays", "000")},`,
        `createDiscordEvents: ${pick("createDiscordEvents", false)},`,
        `fetchRetryAttempts: ${pick("fetchRetryAttempts", "000")},`,
        `requestStaggerMs: ${pick("requestStaggerMs", "000")},`,
        `maxPages: ${pick("maxPages", "000")}`
    ].join("\n");
}

function formatWikiMap(map, guildId = null) {
    const catalogue = guildId ? getServerWikis(guildId) : null;
    return Object.entries(map || {})
        .map(([id, value]) => {
            const label = catalogue ? (catalogue[value]?.name || value) : value;
            // quote labels with separators so the line stays parseable.
            return `${id}: ${/[,"\n]/.test(label) ? `"${label}"` : label}`;
        })
        .join(",\n");
}

// quotes bare keys and removes trailing commas outside of strings, so js-style
// object literals are accepted as json.
function normalizeLooseJson(text) {
    let out = "";
    let inString = false;
    let escaped = false;
    let lastSignificant = "";

    const append = ch => {
        out += ch;
        if (!/\s/.test(ch)) lastSignificant = ch;
    };
    // a value end directly followed by a new key means the comma is missing.
    const needsComma = () => /[}\]"\dA-Za-z]/.test(lastSignificant);

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];

        if (inString) {
            out += ch;
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') {
                inString = false;
                lastSignificant = '"';
            }
            continue;
        }

        if (ch === '"') {
            if (needsComma()) append(",");
            inString = true;
            append(ch);
            continue;
        }

        if (ch === "{" || ch === "[") {
            if (needsComma()) append(",");
            append(ch);
            continue;
        }

        if (ch === ",") {
            let j = i + 1;
            while (j < text.length && /\s/.test(text[j])) j++;
            if (text[j] === "}" || text[j] === "]") continue; // trailing comma
            append(ch);
            continue;
        }

        if (/[A-Za-z_$]/.test(ch)) {
            let j = i;
            while (j < text.length && /[A-Za-z0-9_$-]/.test(text[j])) j++;
            let k = j;
            while (k < text.length && /\s/.test(text[k])) k++;
            if (text[k] === ":") {
                if (lastSignificant !== "" && !["{", "[", ",", ":"].includes(lastSignificant)) append(",");
                append(`"${text.slice(i, j)}"`);
                i = j - 1;
                continue;
            }
            // not a key: copy the whole token instead of rescanning it.
            append(text.slice(i, j));
            i = j - 1;
            continue;
        }

        append(ch);
    }

    return out;
}

// quotes bare string values (leaves numbers, booleans, objects and arrays) and
// restores https:// for URL fields that were shown without it.
function quoteBareValues(text) {
    return String(text).split(/\r?\n/).map(line => {
        const match = line.match(/^(\s*)([A-Za-z0-9_$-]+|"[^"]+")\s*:\s*(.*?)(,?)(\s*)$/);
        if (!match) return line;
        const [, indent, rawKey, rawValue, comma, tail] = match;
        const key = rawKey.replace(/^"|"$/g, "");
        let value = rawValue.trim();
        if (!value || value.startsWith("{") || value.startsWith("[")) return line;

        const isUrlKey = /^(baseUrl|apiEndpoint|articlePath)$/i.test(key);
        const quoted = value.startsWith('"') && value.endsWith('"');
        const inner = quoted ? value.slice(1, -1) : value;

        if (isUrlKey && !/^[a-z][a-z0-9+.-]*:\/\//i.test(inner)) {
            value = `"https://${inner}"`;
        } else if (!quoted) {
            if (/^\d{15,}$/.test(value)) {
                // snowflake IDs must stay strings; numbers lose precision.
                return `${indent}${key}: "${value}"${comma}${tail}`;
            }
            if (/^-?\d+(\.\d+)?$/.test(value) || /^(true|false|null)$/i.test(value)) return line;
            value = `"${value}"`;
        }
        return `${indent}${key}: ${value}${comma}${tail}`;
    }).join("\n");
}

// accepts a full json object or a bare fragment like
//   "en": { ... },
//   "zh": { ... }
// indentation, unquoted keys/values and trailing commas don't matter.
// appends the closing brackets for a fragment that was pasted without them.
function closeOpenBraces(text) {
    const stack = [];
    let inString = false;
    let escaped = false;

    for (const ch of String(text)) {
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') inString = true;
        else if (ch === "{" || ch === "[") stack.push(ch);
        else if (ch === "}" || ch === "]") stack.pop();
    }

    return text + stack.reverse().map(open => (open === "{" ? "}" : "]")).join("");
}

// restores https:// for URL fields that were entered without a scheme.
function restoreUrlSchemes(value) {
    if (Array.isArray(value)) return value.map(restoreUrlSchemes);
    if (!value || typeof value !== "object") return value;
    const out = {};
    for (const [key, item] of Object.entries(value)) {
        if (["baseUrl", "apiEndpoint", "articlePath"].includes(key) &&
            typeof item === "string" && item && !/^[a-z][a-z0-9+.-]*:\/\//i.test(item)) {
            out[key] = `https://${item.replace(/^\/+/, "")}`;
        } else {
            out[key] = restoreUrlSchemes(item);
        }
    }
    return out;
}

// splits braces, brackets and commas onto their own lines (outside strings) so
// the line-based tolerant passes also work for one-line input.
function expandForEditing(text) {
    let out = "";
    let inString = false;
    let escaped = false;
    for (const ch of String(text)) {
        if (inString) {
            out += ch;
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') {
            inString = true;
            out += ch;
        } else if (ch === "{" || ch === "[" || ch === ",") {
            out += `${ch}\n`;
        } else if (ch === "}" || ch === "]") {
            out += `\n${ch}`;
        } else {
            out += ch;
        }
    }
    return out;
}

function parseJsonFragment(raw) {
    const text = String(raw || "").trim();

    const prepare = source => {
        const normalized = normalizeLooseJson(quoteBareValues(expandForEditing(source))).replace(/,\s*$/, "");
        const closed = closeOpenBraces(normalized);
        const wrapped = closed.startsWith("{") ? closed : `{${closed}}`;
        // normalize again after wrapping so a trailing comma before the closing
        // brace is removed too.
        return normalizeLooseJson(wrapped);
    };

    const candidates = [];
    const add = value => {
        if (value && !candidates.includes(value)) candidates.push(value);
    };

    // the unmodified input is tried first, so smart quotes inside string
    // contents are preserved. quote normalization is only a fallback.
    add(text);
    add(prepare(text));
    const smart = text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
    if (smart !== text) add(prepare(smart));

    let lastError = null;
    for (const candidate of candidates) {
        try {
            return { value: restoreUrlSchemes(JSON.parse(candidate)) };
        } catch (error) {
            lastError = error;
        }
    }
    return { error: `Invalid JSON: ${lastError.message}` };
}

function parseWikiMap(value) {
    const map = {};
    for (const rawLine of String(value || "").split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line === "{" || line === "}") continue;
        const match = line.match(/^"?(\d{17,20})"?\s*:\s*"?([^"]+?)"?\s*,?$/);
        if (!match) {
            return { error: `Line \`${line.slice(0, 60)}\` must look like \`123456789012345678: wiki-key,\`.` };
        }
        map[match[1]] = match[2];
    }
    return { map };
}

function getExportableSections(guildId) {
    const saved = getSavedConfig(guildId);
    return Object.entries(EXPORT_SECTIONS)
        .filter(([, section]) => section.keys.some(key => saved[key] !== undefined));
}

// mediawiki groups offered in the user lookup configuration modal
// (a checkbox group holds at most 10 options).
const USER_GROUP_OPTIONS = [
    { value: "bureaucrat", label: "Bureaucrat" },
    { value: "sysop", label: "Administrator" },
    { value: "interface-admin", label: "Interface administrator" },
    { value: "bot", label: "Bot" },
    { value: "rollbacker", label: "Rollbacker" },
    { value: "patroller", label: "Patroller" },
    { value: "autopatrolled", label: "Autopatrolled" },
    { value: "checkuser", label: "Check user" },
    { value: "oversight", label: "Oversight" },
    { value: "confirmed", label: "Confirmed" }
];

// discord's checkbox group limit.
const MAX_CHECKBOX_OPTIONS = 10;
// guildId -> group names fetched from that server's wiki.
const userGroupOptions = new Map();
// modal nonce -> group values shown when it was opened.
const userGroupSnapshots = new Map();

async function loadUserGroups(guildId) {
    const wiki = getServerWiki(guildId, getDefaultWikiKey(guildId));
    const groups = await getWikiUserGroups(wiki);
    // 10 per checkbox group, 4 groups fit next to the checkbox.
    if (groups.length > 0) userGroupOptions.set(guildId, groups.slice(0, MAX_CHECKBOX_OPTIONS * 4));
}

function getUserGroupOptions(guildId) {
    const groups = userGroupOptions.get(guildId);
    if (groups && groups.length > 0) {
        return groups.map(name => ({ value: name, label: name.replace(/-/g, " ") }));
    }
    return USER_GROUP_OPTIONS;
}

// individual games for the speedrun configuration modal.
const SPEEDRUN_GAMES = [
    { value: "sb64", label: "sb64", description: "SUPER BLOX 64 leaderboards" },
    { value: "sr", label: "sr", description: "Superstar Racers leaderboards" },
    { value: "abj", label: "abj", description: "A Block's Journey leaderboards" },
    { value: "utg", label: "utg", description: "untitled tag game leaderboards" },
    { value: "ufg", label: "ufg", description: "untitled farming game leaderboards" }
];

function formatWikiKeyList(guildId) {
    const catalogue = getServerWikis(guildId);
    const custom = getCustomWikis(guildId);
    const lines = Object.entries(catalogue).map(([key, wiki]) =>
        `* \`${wiki.name || key}\`${custom[key] ? " (custom)" : ""}`
    );
    return lines.join("\n") || "*none*";
}

function minutesValue(ms) {
    const value = Number(ms) / 60000;
    return String(Number.isFinite(value) ? Number(value.toFixed(2)) : 0);
}

// accepts a custom emoji mention (<:name:id> / <a:name:id>) or a bare ID.
function normalizeEmojiId(value) {
    const text = String(value || "").trim();
    const match = text.match(/^<a?:?([A-Za-z0-9_~]+):(\d+)>$/);
    return match ? match[2] : text;
}

function toEntryList(universes) {
    if (universes === undefined || universes === null) return [];
    return Array.isArray(universes) ? universes : [universes];
}

function entryUniverseId(entry) {
    return String(entry && typeof entry === "object" ? (entry.universeId || entry.id || "") : entry);
}

function entryObject(entry) {
    return entry && typeof entry === "object" ? { ...entry } : { universeId: String(entry) };
}

// prefill for one aspect of the tracker entries.
function formatTrackerAspect(distribution, aspect) {
    const entries = new Map();
    for (const universes of Object.values(distribution || {})) {
        for (const entry of toEntryList(universes)) {
            const universeId = entryUniverseId(entry);
            if (!universeId || entries.has(universeId)) continue;
            const object = entryObject(entry);
            const out = { universeId };
            if (aspect === "visit") {
                if ((object.visitSet ?? object.visit) === false) out.visitSet = false;
                if ((object.visitPing ?? object.ping) === true) out.visitPing = true;
                if (Number(object.frequency) > 0) out.frequency = Number(object.frequency);
            } else {
                if ((object.updateSet ?? object.update) === false) out.updateSet = false;
                if ((object.updatePing ?? object.ping) === false) out.updatePing = false;
            }
            entries.set(universeId, Object.keys(out).length === 1 ? universeId : out);
        }
    }
    // multiline so the entries are easy to edit.
    return JSON.stringify([...entries.values()], null, 2);
}

function parseTrackerEntries(raw) {
    let input = [];
    if (raw) {
        try {
            const parsed = JSON.parse(normalizeLooseJson(raw));
            input = Array.isArray(parsed) ? parsed : [parsed];
        } catch {
            // plain comma separated IDs still work.
            input = raw.split(/[,\s]+/).filter(Boolean);
        }
    }

    const entries = [];
    for (const item of input) {
        const object = entryObject(item);
        const universeId = entryUniverseId(object);
        if (!/^\d+$/.test(universeId)) {
            return { error: `Invalid universe \`${String(universeId).slice(0, 40)}\`.` };
        }
        entries.push({ ...object, universeId });
    }
    return { entries };
}

// merges one aspect (visit/update) into each selected channel's entries. entries
// left out of the submitted list are disabled for that aspect; the other
// aspect is never touched.
function applyTrackerAspect(guildId, selectedIds, entries, aspect) {
    const knownDistribution = getTrackerConfig(guildId).distribution || {};
    const submitted = entries.length > 0
        ? new Map(entries.map(entry => [entry.universeId, entry]))
        : null;
    const distribution = structuredClone(knownDistribution);

    for (const channelId of selectedIds) {
        const byId = new Map(toEntryList(knownDistribution[channelId]).map(entry => {
            const object = entryObject(entry);
            return [entryUniverseId(object), object];
        }));

        if (submitted) {
            for (const [universeId, entry] of submitted) {
                const current = byId.get(universeId) || { universeId };
                const next = { ...current, universeId };
                if (aspect === "visit") {
                    next.visitSet = entry.visitSet !== false;
                    next.visitPing = entry.visitPing === true;
                    if (Number(entry.frequency) > 0) next.frequency = Number(entry.frequency);
                } else {
                    next.updateSet = entry.updateSet !== false;
                    next.updatePing = entry.updatePing !== false;
                }
                byId.set(universeId, next);
            }
            for (const [universeId, entry] of byId) {
                if (submitted.has(universeId)) continue;
                if (aspect === "visit") entry.visitSet = false;
                else entry.updateSet = false;
            }
        }

        distribution[channelId] = [...byId.values()];
    }
    return distribution;
}

function checkboxGroup({ id, options }) {
    return new CheckboxGroupBuilder()
        .setCustomId(id)
        // every option can be chosen (and none).
        .setMinValues(0)
        .setMaxValues(Math.max(1, options.length))
        .setRequired(false)
        .addOptions(
            options.map(option => {
                const builder = new CheckboxGroupOptionBuilder()
                    .setLabel(String(option.label).slice(0, 100))
                    .setValue(option.value)
                    .setDefault(Boolean(option.default));
                if (option.description) builder.setDescription(String(option.description).slice(0, 100));
                return builder;
            })
        );
}

function buildModal(type, guild, { origin = "component" } = {}) {
    const profile = getServerProfile(guild.id);
    const member = guild.members?.me;
    // same fallback as the panel: show what discord already has.
    const nickname = profile.name || member?.nickname || "";
    const enabledWikis = getEnabledWikiKeys(guild.id);
    const catalogue = getServerWikis(guild.id);
    const defaultWiki = getDefaultWikiKey(guild.id);
    const modal = new ModalBuilder().setCustomId(createModalId(type, guild.id, origin));

    if (type === "profile") {
        modal.setTitle("Server profile").addLabelComponents(
            new LabelBuilder().setLabel("Nickname (empty removes it)").setTextInputComponent(
                textInput({ id: "name", value: nickname })
            ),
            new LabelBuilder().setLabel("Bio (empty removes it)").setTextInputComponent(
                textInput({ id: "bio", value: profile.bio, style: TextInputStyle.Paragraph })
            ),
            new LabelBuilder().setLabel("Remove profile picture").setCheckboxComponent(
                new CheckboxBuilder().setCustomId("removePfp")
            ),
            new LabelBuilder().setLabel("Profile picture (optional)").setFileUploadComponent(
                fileUpload({ id: "pfp_file" })
            ),
            new LabelBuilder().setLabel("Banner (optional)").setFileUploadComponent(
                fileUpload({ id: "banner_file" })
            )
        );
    } else if (type === "commands") {
        modal.setTitle("Commands").addLabelComponents(
            new LabelBuilder().setLabel("Enabled commands").setCheckboxGroupComponent(
                checkboxGroup({
                    id: "commands",
                    options: getModalCommands(guild.id).map(name => ({
                        label: `/${name}`,
                        value: name,
                        description: COMMAND_DESCRIPTIONS[name],
                        default: getServerCommandEnabled(guild.id, name)
                    }))
                })
            )
        );
    } else if (type === "features") {
        modal.setTitle("Features").addLabelComponents(
            new LabelBuilder().setLabel("Enabled features").setCheckboxGroupComponent(
                checkboxGroup({
                    id: "features",
                    options: getAvailableFeatures(guild.id).map(name => ({
                        label: FEATURE_LABELS[name] || name,
                        value: name,
                        description: FEATURE_DESCRIPTIONS[name],
                        default: getServerFeature(guild.id, name)
                    }))
                })
            )
        );
    } else if (type === "speedrun") {
        modal.setTitle("Speedrun configuration").addLabelComponents(
            new LabelBuilder().setLabel("Games shown in /speedrun").setCheckboxGroupComponent(
                checkboxGroup({
                    id: "speedrunGames",
                    options: SPEEDRUN_GAMES.map(game => ({
                        label: game.label,
                        value: game.value,
                        description: game.description,
                        default: isSpeedrunGameEnabled(guild.id, game.value)
                    }))
                })
            ),
            new LabelBuilder().setLabel("Button emoji ID (empty = default)").setTextInputComponent(
                textInput({ id: "speedrunEmoji", value: getServerConfig(guild.id).speedrunEmoji || "" })
            )
        );
    } else if (type === "talkwatcher") {
        const talkLabels = [
            new LabelBuilder().setLabel("Talk page watcher channel ID").setDescription("A channel, forum post or thread ID").setTextInputComponent(
                textInput({ id: "talkChannelId", value: getWatcherChannel(guild.id, "talk") || "" })
            ),
            new LabelBuilder().setLabel("Talk check interval (minutes)").setTextInputComponent(
                textInput({ id: "talkIntervalMinutes", value: minutesValue(getWatcherInterval(guild.id, "talk")) })
            )
        ];
        // a select needs at least one option.
        if (Object.keys(catalogue).length > 0) {
            talkLabels.push(
                new LabelBuilder().setLabel("Talk pages to watch").setStringSelectMenuComponent(
                    new StringSelectMenuBuilder()
                        .setCustomId("talkWikis")
                        .setPlaceholder("Wikis (empty = default wiki)")
                        .setMinValues(0)
                        .setMaxValues(Math.min(25, Object.keys(catalogue).length))
                        .setRequired(false)
                        .addOptions(Object.entries(catalogue).slice(0, 25).map(([key, wiki]) => ({
                            label: String(wiki.name).slice(0, 100),
                            value: key,
                            default: getTalkWikis(guild.id).includes(key)
                        })))
                )
            );
        }
        modal.setTitle("Talk watcher").addLabelComponents(talkLabels);
    } else if (type === "deletionwatcher") {
        const deletionLabels = [
            new LabelBuilder().setLabel("Deletion watcher channel ID").setDescription("A channel, forum post or thread ID").setTextInputComponent(
                textInput({ id: "deletionChannelId", value: getWatcherChannel(guild.id, "deletion") || "" })
            ),
            new LabelBuilder().setLabel("Deletion check interval (minutes)").setTextInputComponent(
                textInput({ id: "deletionIntervalMinutes", value: minutesValue(getWatcherInterval(guild.id, "deletion")) })
            )
        ];
        if (Object.keys(catalogue).length > 0) {
            const currentDeletionWiki = resolveWikiKey(guild.id, getDeletionWiki(guild.id));
            deletionLabels.push(
                new LabelBuilder().setLabel("Wiki to watch").setStringSelectMenuComponent(
                    new StringSelectMenuBuilder()
                        .setCustomId("deletionWiki")
                        .setPlaceholder("Pick a wiki")
                        .setMinValues(0)
                        .setMaxValues(1)
                        .setRequired(false)
                        .addOptions(Object.entries(catalogue).slice(0, 25).map(([key, wiki]) => ({
                            label: String(wiki.name).slice(0, 100),
                            value: key,
                            default: key === currentDeletionWiki
                        })))
                )
            );
        }
        modal.setTitle("Deletion watcher").addLabelComponents(deletionLabels);
    } else if (type === "upload") {
        const upload = getUploadConfig();
        modal.setTitle("Upload").addLabelComponents(
            new LabelBuilder().setLabel("Pending upload expiry (minutes)").setTextInputComponent(
                textInput({ id: "pendingTtlMinutes", value: String(Math.round((upload.pendingTtlMs || 0) / 60000)) })
            ),
            new LabelBuilder().setLabel("Max file size (MB)").setTextInputComponent(
                textInput({ id: "maxFileMb", value: String(Math.round((upload.maxFileBytes || 0) / (1024 * 1024))) })
            ),
            new LabelBuilder().setLabel("Max total size (MB)").setTextInputComponent(
                textInput({ id: "maxTotalMb", value: String(Math.round((upload.maxTotalBytes || 0) / (1024 * 1024))) })
            ),
            new LabelBuilder().setLabel("MediaWiki session reuse (minutes)").setTextInputComponent(
                textInput({ id: "sessionTtlMinutes", value: String(Math.round((upload.sessionTtlMs || 0) / 60000)) })
            )
        );
    } else if (type === "tracker") {
        const tracker = getTrackerConfig(guild.id);
        const selectedChannels = Object.keys(tracker.distribution || {});
        const visitPingRoleId = getServerConfig(guild.id).visitPingRoleId || "";
        modal.setTitle("Visit tracker").addLabelComponents(
            new LabelBuilder().setLabel("Channels").setChannelSelectMenuComponent(
                new ChannelSelectMenuBuilder()
                    .setCustomId("channels")
                    .setMinValues(0)
                    .setMaxValues(5)
                    .setRequired(false)
                    .setDefaultChannels(...selectedChannels.slice(0, 5))
            ),
            new LabelBuilder().setLabel("Ping role").setDescription("For visit milestones (falls back to the update role)").setRoleSelectMenuComponent(
                new RoleSelectMenuBuilder()
                    .setCustomId("role")
                    .setMinValues(0)
                    .setMaxValues(1)
                    .setRequired(false)
                    .setDefaultRoles(...(visitPingRoleId ? [visitPingRoleId] : []))
            ),
            new LabelBuilder().setLabel("Visit milestone interval").setTextInputComponent(
                textInput({ id: "frequency", value: String(tracker.frequency || "") })
            ),
            new LabelBuilder().setLabel("Universes (JSON)").setDescription("\"id\" or {\"universeId\", visitSet, visitPing, frequency}").setTextInputComponent(
                textInput({ id: "universes", value: formatTrackerAspect(tracker.distribution, "visit"), style: TextInputStyle.Paragraph })
            )
        );
    } else if (type === "updatetracker") {
        const tracker = getTrackerConfig(guild.id);
        const selectedChannels = Object.keys(tracker.distribution || {});
        const trackerRoleId = getServerConfig(guild.id).trackerRoleId || "";
        modal.setTitle("Update tracker").addLabelComponents(
            new LabelBuilder().setLabel("Channels").setChannelSelectMenuComponent(
                new ChannelSelectMenuBuilder()
                    .setCustomId("channels")
                    .setMinValues(0)
                    .setMaxValues(5)
                    .setRequired(false)
                    .setDefaultChannels(...selectedChannels.slice(0, 5))
            ),
            new LabelBuilder().setLabel("Ping role").setDescription("No role means no pings at all").setRoleSelectMenuComponent(
                new RoleSelectMenuBuilder()
                    .setCustomId("role")
                    .setMinValues(0)
                    .setMaxValues(1)
                    .setRequired(false)
                    .setDefaultRoles(...(trackerRoleId ? [trackerRoleId] : []))
            ),
            new LabelBuilder().setLabel("Ping again after (hours)").setDescription("Quiet period before a single update can ping again (0 = always)").setTextInputComponent(
                textInput({ id: "pingAfterHours", value: String(Math.round((tracker.updatePingAfterMs || 0) / 3600000)) })
            ),
            new LabelBuilder().setLabel("Universes (JSON)").setDescription("\"id\" or {\"universeId\", updateSet, updatePing}").setTextInputComponent(
                textInput({ id: "universes", value: formatTrackerAspect(tracker.distribution, "update"), style: TextInputStyle.Paragraph })
            )
        );
    } else if (type === "eventtracker") {
        const event = getEventTrackerConfig(guild.id);
        const roleId = getServerConfig(guild.id).eventTracker?.roleId
            || getServerConfig(guild.id).trackerRoleId
            || "";
        modal.setTitle("Event tracker").addLabelComponents(
            new LabelBuilder().setLabel("Visibility (public/private)").setTextInputComponent(
                textInput({ id: "visibility", value: String(event.visibility || "public") })
            ),
            new LabelBuilder().setLabel("Grace period after an event ends (days)").setTextInputComponent(
                textInput({ id: "graceDays", value: String(event.pastEventGraceDays || "") })
            ),
            new LabelBuilder().setLabel("Check interval (minutes)").setTextInputComponent(
                textInput({ id: "intervalMinutes", value: minutesValue(event.intervalMs || 0) })
            ),
            new LabelBuilder().setLabel("Ping role").setRoleSelectMenuComponent(
                new RoleSelectMenuBuilder()
                    .setCustomId("role")
                    .setMinValues(0)
                    .setMaxValues(1)
                    .setRequired(false)
                    .setDefaultRoles(...(roleId ? [roleId] : []))
            ),
            new LabelBuilder().setLabel("Advanced").setDescription("lookaheadDays, distribution, createDiscordEvents, fetchRetryAttempts, requestStaggerMs, maxPages").setTextInputComponent(
                textInput({ id: "advanced", value: formatEventAdvanced(guild.id), style: TextInputStyle.Paragraph })
            )
        );
    } else if (type === "contribs") {
        modal.setTitle("Contribs configuration").addLabelComponents(
            new LabelBuilder().setLabel("Score emoji ID (empty = default)").setTextInputComponent(
                textInput({ id: "contribsEmoji", value: getServerConfig(guild.id).contribsEmoji || "" })
            )
        );
    } else if (type === "cosmetic") {
        modal.setTitle("Cosmetic").addLabelComponents(
            new LabelBuilder().setLabel("Wiki key used for outfit lookups").setTextInputComponent(
                textInput({ id: "cosmeticWiki", value: getServerConfig(guild.id).cosmeticWiki || "untitled-tag-game" })
            )
        );
    } else if (type === "wikiconfig") {
        const defaultWikiOptions = (enabledWikis.length ? enabledWikis : Object.keys(catalogue)).slice(0, 25).map(key => {
            const wikiUrl = String(catalogue[key]?.baseUrl || "")
                .replace(/^https?:\/\//i, "")
                .replace(/[[\]]/g, "")
                .replace(/\/+$/, "");
            let description = `Set this wiki as default; ${wikiUrl}`.trim();
            if (description.length > 100) description = `${description.slice(0, 97)}...`;
            return {
                label: String(catalogue[key]?.name || key).slice(0, 100),
                value: key,
                description,
                default: key === defaultWiki
            };
        });
        const labels = [];
        if (defaultWikiOptions.length > 0) {
            labels.push(
                new LabelBuilder().setLabel("Default wiki").setDescription("Save first, then set the default wiki with the newly added wikis.").setStringSelectMenuComponent(
                    new StringSelectMenuBuilder()
                        .setCustomId("defaultWiki")
                        .setPlaceholder("Choose a wiki")
                        .setRequired(false)
                        .addOptions(defaultWikiOptions)
                )
            );
        }
        labels.push(
            new LabelBuilder().setLabel("Wiki map").setDescription("One per line: ID: wiki-name, (quotes and commas optional)").setTextInputComponent(
                textInput({ id: "wikiMap", value: formatWikiMap(getServerWikiMap(guild.id), guild.id) || formatWikiMap(PLACEHOLDER_WIKI_MAP), style: TextInputStyle.Paragraph })
            ),
            new LabelBuilder().setLabel("Wikis (JSON)").setDescription("prefix optional (~5 chars for [[p:page]]); defaults to the lowercased name without spaces").setTextInputComponent(
                textInput({ id: "wikiJson", value: formatWikiCatalogue(guild.id), style: TextInputStyle.Paragraph })
            ),
            new LabelBuilder().setLabel("Remove wikis (comma separated)").setTextInputComponent(
                textInput({ id: "wikiKey" })
            )
        );
        modal.setTitle("Wiki configuration").addLabelComponents(labels);
    } else if (type === "export") {
        modal.setTitle("Export configuration").addLabelComponents(
            new LabelBuilder().setLabel("What to include").setCheckboxGroupComponent(
                checkboxGroup({
                    id: "exportSections",
                    options: getExportableSections(guild.id).map(([key, section]) => ({
                        label: section.label,
                        value: key,
                        description: section.description,
                        default: true
                    }))
                })
            )
        );
    } else if (type === "userlookup") {
        const lookup = getUserLookupConfig(guild.id);
        const options = getUserGroupOptions(guild.id);
        // discord allows 10 options per checkbox group and 5 components per
        // modal, so the list continues in extra groups (4 groups max).
        const chunks = [];
        for (let index = 0; index < options.length && chunks.length < 4; index += MAX_CHECKBOX_OPTIONS) {
            chunks.push(options.slice(index, index + MAX_CHECKBOX_OPTIONS));
        }

        const labels = [
            new LabelBuilder().setLabel("Exclude implicit groups").setCheckboxComponent(
                new CheckboxBuilder().setCustomId("excludeImplicit").setDefault(lookup.excludeImplicitGroups)
            )
        ];
        chunks.forEach((chunk, index) => {
            labels.push(
                new LabelBuilder()
                    .setLabel(index === 0 ? "Groups to show" : `Groups to show (${index + 1})`)
                    .setDescription(`From the wiki (${index === 0 ? "max 10 each" : "continued"})`)
                    .setCheckboxGroupComponent(
                        checkboxGroup({
                            id: `groups${index}`,
                            options: chunk.map(group => ({
                                label: group.label,
                                value: group.value,
                                default: !lookup.hiddenGroups.includes(group.value)
                            }))
                        })
                    )
            );
        });
        // remember exactly what was shown for this modal instance.
        const nonce = String(modal.data?.custom_id || "").split(":").pop();
        if (nonce) {
            if (userGroupSnapshots.size > 200) userGroupSnapshots.delete(userGroupSnapshots.keys().next().value);
            userGroupSnapshots.set(nonce, chunks.flat().map(group => group.value));
        }
        modal.setTitle("User lookup").addLabelComponents(labels);
    } else if (type === "permissions") {
        const roles = getInterwikiRoles(guild.id);
        const users = getInterwikiUsers(guild.id);
        modal.setTitle("Permissions").addComponents(
            new TextDisplayBuilder().setContent(
                "Choose who can use interwiki links such as `[[mh:meta:Main Page]]` or `[[fandom:test:Page]]`. Leave both empty to allow @everyone."
            )
        ).addLabelComponents(
            new LabelBuilder().setLabel("Roles that can use interwiki").setDescription("Empty = @everyone").setRoleSelectMenuComponent(
                new RoleSelectMenuBuilder()
                    .setCustomId("interwikiRoles")
                    .setMinValues(0)
                    .setMaxValues(25)
                    .setRequired(false)
                    .setDefaultRoles(...roles)
            ),
            new LabelBuilder().setLabel("Users that can use interwiki").setDescription("In addition to the roles").setUserSelectMenuComponent(
                new UserSelectMenuBuilder()
                    .setCustomId("interwikiUsers")
                    .setMinValues(0)
                    .setMaxValues(25)
                    .setRequired(false)
                    .setDefaultUsers(...users)
            )
        );
    } else if (type === "import") {
        modal.setTitle("Import configuration").addLabelComponents(
            new LabelBuilder().setLabel("Configuration code").setTextInputComponent(
                textInput({
                    id: "code",
                    style: TextInputStyle.Paragraph,
                    required: true,
                    placeholder: "WGC1."
                })
            )
        );
    } else {
        return null;
    }
    return modal;
}

async function refreshPanel(interaction, note = null) {
    try {
        await interaction.editReply({ components: buildPanelComponents(interaction.guild, note) });
    } catch (error) {
        console.warn("Failed to update the admin panel:", error.rawError ? JSON.stringify(error.rawError) : error.message);
        // never leave the user with a generic discord error.
        await interaction.followUp({
            content: note || "Settings saved, but the panel could not be updated. Run /panel again.",
            flags: MessageFlags.Ephemeral
        }).catch(() => { });
    }
}

// works both before and after an interaction has been acknowledged.
function replyError(interaction, content) {
    const payload = { content, flags: MessageFlags.Ephemeral };
    return (interaction.deferred || interaction.replied
        ? interaction.followUp(payload)
        : interaction.reply(payload)).catch(() => { });
}

function replySaveError(interaction) {
    return replyError(interaction, "Could not save your settings. Please try again later.");
}

// human-readable names for the permissions checked in the modals.
const PERMISSION_LABELS = {
    [PermissionFlagsBits.CreateEvents]: "Create Events",
    [PermissionFlagsBits.ManageEvents]: "Manage Events",
    [PermissionFlagsBits.ManageWebhooks]: "Manage Webhooks",
    [PermissionFlagsBits.MentionEveryone]: "Mention Everyone",
    [PermissionFlagsBits.ChangeNickname]: "Change Nickname",
    [PermissionFlagsBits.ManageNicknames]: "Manage Nicknames"
};

async function getMissingBotPermissions(interaction, required) {
    let me = interaction.guild?.members?.me;
    if (!me && interaction.guild?.members?.fetchMe) {
        me = await interaction.guild.members.fetchMe().catch(() => null);
    }
    const permissions = me?.permissions;
    // without a resolvable member, report everything as missing.
    if (!permissions) return required.map(permission => PERMISSION_LABELS[permission] || String(permission));
    return required
        .filter(permission => !permissions.has(permission))
        .map(permission => PERMISSION_LABELS[permission] || String(permission));
}

// reverts the panel to the saved state and explains the missing permissions.
async function denyAction(interaction, missing, extra = null) {
    await refreshPanel(interaction);
    return replyError(interaction, [
        `Missing permissions: ${missing.map(label => `**${label}**`).join(", ")}`,
        extra,
        "Configure this action again."
    ].filter(Boolean).join("\n"));
}

function isPermissionError(error) {
    return error?.code === 50013 || /missing permissions/i.test(String(error?.message || ""));
}

// re-registers the server's slash commands and reports a failure instead of
// only logging it, so the panel never claims commands that discord hasn't got.
async function syncGuildCommandsOrReport(guild) {
    try {
        await syncGuildCommands(guild);
        return null;
    } catch (error) {
        console.warn("Failed to re-register commands:", error.rawError ? JSON.stringify(error.rawError) : error.message);
        return `Could not update this server's slash commands: ${error.message}`;
    }
}

// --- wiki config helpers (shared by the combined modal) ---

function applyWikiMapValue(guildId, value, catalogue = getServerWikis(guildId)) {
    const parsed = parseWikiMap(value);
    if (parsed.error) return { error: parsed.error };
    // the barebones example is ignored when submitted unchanged.
    if (JSON.stringify(parsed.map) === JSON.stringify(PLACEHOLDER_WIKI_MAP)) return {};

    const resolved = {};
    const unknown = [];
    for (const [channelId, rawKey] of Object.entries(parsed.map)) {
        const key = resolveWikiKey(guildId, rawKey);
        if (!key) unknown.push(rawKey);
        else resolved[channelId] = key;
    }
    if (unknown.length > 0) {
        return { error: `Unknown wiki name(s): ${[...new Set(unknown)].map(key => `\`${key}\``).join(", ")}. Add them with Add wiki first.` };
    }

    return setWikiMap(guildId, resolved)
        ? { note: Object.keys(resolved).length > 0 ? "Wiki map saved." : "Wiki map cleared." }
        : { error: "Could not save your settings. Please try again later." };
}

// full wiki catalogue as loose json, keyed by wiki name, for manual editing.
function formatWikiCatalogue(guildId) {
    const catalogue = getServerWikis(guildId);
    const entries = Object.entries(catalogue);
    if (entries.length === 0) return ADD_WIKI_PREFILL;

    const out = {};
    const usedNames = new Set();
    for (const [key, wiki] of entries) {
        let label = wiki.name || key;
        // duplicate names fall back to the internal key, which also resolves.
        if (usedNames.has(label.toLowerCase())) label = key;
        usedNames.add(label.toLowerCase());

        out[label] = {
            baseUrl: wiki.baseUrl,
            prefix: wiki.prefix || key,
            ...(wiki.emoji ? { emoji: wiki.emoji } : {})
        };
    }
    return stripOuterBraces(formatLooseJson(out));
}

// resolves the api endpoint and article path from a wiki's base URL using
// siteinfo (api.php always sits next to index.php).
async function discoverWikiEndpoints(baseUrl) {
    const root = String(baseUrl || "").trim().replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(root)) return null;

    for (const apiPath of ["/api.php", "/w/api.php"]) {
        try {
            const res = await fetch(`${root}${apiPath}?action=query&meta=siteinfo&siprop=general&format=json&formatversion=2`, {
                headers: { "User-Agent": getBotUserAgent() },
                signal: AbortSignal.timeout(5000)
            });
            if (!res.ok) continue;
            const general = (await res.json()).query?.general;
            if (!general) continue;

            const server = String(general.server || root).replace(/\/+$/, "");
            // api.php is index.php's sibling in $wgScriptPath.
            const script = String(general.script || "");
            const apiScript = script.endsWith("/")
                ? `${script}api.php`
                : script.replace(/index\.php$/i, "api.php");
            if (!/api\.php$/i.test(apiScript)) continue;

            let articlePath = String(general.articlepath || "/").replace(/\$1$/, "");
            if (!articlePath.startsWith("/")) articlePath = `/${articlePath}`;
            if (!articlePath.endsWith("/")) articlePath += "/";

            return {
                baseUrl: server,
                apiEndpoint: `${server}${apiScript}`,
                articlePath: `${server}${articlePath}`
            };
        } catch {
            // try the next API path.
        }
    }
    return null;
}

async function applyNewWikis(guildId, raw, setDefault) {
    // the editor is prefilled with the whole catalogue and capped by discord's
    // field length; an unchanged (possibly truncated) value must not be parsed.
    if (raw.trim() === formatWikiCatalogue(guildId).slice(0, 4000).trim()) return {};

    const parsedResult = parseJsonFragment(raw);
    if (parsedResult.error) {
        // give the submitted text back so it isn't lost.
        const preview = raw.length > 1200 ? `${raw.slice(0, 1200)}...` : raw;
        return { error: `${parsedResult.error}\nYour input:\n\`\`\`\n${preview}\n\`\`\`` };
    }

    const parsed = parsedResult.value;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { error: "The JSON must be an object of wikiName: { ... }." };
    }
    // drop the example entry when it was submitted unchanged.
    if (JSON.stringify(parsed["example-wiki"]) === JSON.stringify(ADD_WIKI_TEMPLATE["example-wiki"])) {
        delete parsed["example-wiki"];
    }
    const entries = Object.entries(parsed);
    if (entries.length === 0) return {};

    const catalogue = getServerWikis(guildId);
    const usedPrefixes = new Map();
    for (const [key, wiki] of Object.entries(catalogue)) {
        usedPrefixes.set(String(wiki.prefix || "").toLowerCase(), key);
    }

    let requestedDefault = null;
    const prepared = []; // { targetKey, data }
    const preparedNames = new Set();

    for (const [rawKey, wiki] of entries) {
        if (!wiki || typeof wiki !== "object" || Array.isArray(wiki)) {
            return { error: `\`${rawKey}\` must be an object.` };
        }
        // the key is the wiki name; a `name` field is optional and wins.
        const name = typeof wiki.name === "string" && wiki.name.trim() ? wiki.name.trim() : rawKey.trim();
        if (!name) return { error: `\`${rawKey}\` needs a name.` };

        // an existing wiki with the same name is updated, not duplicated.
        const sameName = Object.keys(catalogue)
            .filter(item => String(catalogue[item].name || "").toLowerCase() === name.toLowerCase());
        let targetKey = null;
        if (sameName.length > 1) {
            const exact = sameName.filter(item => catalogue[item].name === name);
            if (exact.length !== 1) {
                return { error: `More than one wiki is named like \`${name}\`; use the exact capitalisation.` };
            }
            targetKey = exact[0];
        } else if (sameName.length === 1) {
            targetKey = sameName[0];
        } else if (catalogue[rawKey]) {
            targetKey = rawKey;
        }

        if (!targetKey) {
            // new wikis get a key derived from their name; users never type keys.
            const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "wiki";
            let candidate = base;
            let index = 2;
            while (catalogue[candidate] || prepared.some(item => item.targetKey === candidate)) {
                candidate = `${base.slice(0, 24)}-${index++}`;
            }
            targetKey = candidate;
        }

        // two wikis can't share a name.
        const nameConflict = Object.keys(catalogue)
            .find(item => item !== targetKey && String(catalogue[item].name || "").toLowerCase() === name.toLowerCase());
        if (nameConflict) {
            return { error: `A wiki named \`${catalogue[nameConflict].name || name}\` already exists.` };
        }
        if (preparedNames.has(name.toLowerCase())) {
            return { error: `A wiki named \`${name}\` appears twice in this submission.` };
        }
        preparedNames.add(name.toLowerCase());

        const existing = catalogue[targetKey];
        const baseUrl = String(wiki.baseUrl || existing?.baseUrl || "").trim().replace(/\/+$/, "");
        if (!isHttpUrl(baseUrl)) {
            return { error: `\`${name}\`: baseUrl must be an http(s) URL.` };
        }

        let prefix;
        if (typeof wiki.prefix === "string" && wiki.prefix.trim()) {
            prefix = wiki.prefix.trim();
        } else if (existing?.prefix) {
            prefix = existing.prefix;
        } else {
            // must match the inline parser's [A-Za-z][A-Za-z0-9_-]* rule.
            prefix = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "");
            if (!/^[a-z]/.test(prefix)) prefix = `w${prefix || targetKey}`;
        }
        const owner = usedPrefixes.get(prefix.toLowerCase());
        if (owner && owner !== targetKey) {
            return { error: `The prefix \`${prefix}\` is already used by another wiki in this server.` };
        }
        usedPrefixes.set(prefix.toLowerCase(), targetKey);

        if (wiki.default === true && !requestedDefault) requestedDefault = targetKey;

        // emoji IDs are numeric, so the loose prefill may hand them over as numbers.
        const emojiInput = wiki.emoji !== undefined && wiki.emoji !== null ? String(wiki.emoji).trim() : "";
        const emoji = emojiInput || existing?.emoji || "";

        // apiEndpoint and articlePath default to the existing values; discovery
        // only runs when one is still missing.
        let apiEndpoint = String(wiki.apiEndpoint || existing?.apiEndpoint || "").trim();
        let articlePath = String(wiki.articlePath || existing?.articlePath || "").trim();
        if (!apiEndpoint || !articlePath) {
            const discovered = await discoverWikiEndpoints(baseUrl);
            if (!discovered) {
                return { error: `Could not find the MediaWiki API for ${baseUrl}. Add apiEndpoint and articlePath manually.` };
            }
            apiEndpoint = apiEndpoint || discovered.apiEndpoint;
            articlePath = articlePath || discovered.articlePath;
        }
        if (!isHttpUrl(apiEndpoint)) {
            return { error: `\`${name}\`: apiEndpoint must be an http(s) URL.` };
        }
        if (!articlePath.endsWith("/")) articlePath += "/";
        if (!isHttpUrl(articlePath)) {
            return { error: `\`${name}\`: articlePath must be an http(s) URL.` };
        }

        // untouched entries (the field is prefilled with the whole catalogue)
        // are not rewritten as overrides.
        if (existing &&
            existing.name === name &&
            existing.baseUrl === baseUrl &&
            existing.apiEndpoint === apiEndpoint &&
            existing.articlePath === articlePath &&
            String(existing.prefix || "") === prefix &&
            String(existing.emoji || "") === emoji) {
            continue;
        }

        prepared.push({
            targetKey,
            data: {
                name,
                baseUrl,
                apiEndpoint,
                articlePath,
                prefix,
                ...(emoji ? { emoji } : {})
            }
        });
    }

    if (prepared.length === 0) return {};

    const current = getServerConfig(guildId);
    const customWikis = { ...(current.customWikis || {}) };
    for (const { targetKey, data } of prepared) customWikis[targetKey] = data;

    const targetKeys = prepared.map(item => item.targetKey);
    const patch = { customWikis };
    if (Array.isArray(current.wikis)) {
        patch.wikis = [...new Set([
            ...current.wikis.filter(item => catalogue[item] || customWikis[item]),
            ...targetKeys
        ])];
    }
    if (setDefault && !requestedDefault && targetKeys.length > 0) requestedDefault = targetKeys[0];
    if (requestedDefault) patch.defaultWiki = requestedDefault;

    // one write, so a failed batch leaves the wiki list unchanged.
    if (!setServerOverrides(guildId, patch)) {
        return { error: "Could not save your settings. Please try again later.", changed: false };
    }
    return { note: `Saved ${targetKeys.length} wiki${targetKeys.length === 1 ? "" : "s"}.`, changed: true };
}

function applyRemovedWikis(guildId, rawValue) {
    const input = String(rawValue || "").trim();
    if (!input) return { error: "At least one wiki is required." };

    // names may contain commas, so a single matching name wins over splitting.
    const keys = resolveWikiKey(guildId, input)
        ? [input]
        : [...new Set(input.split(",").map(key => key.trim()).filter(Boolean))];

    const catalogue = getServerWikis(guildId);
    const alreadyRemoved = getRemovedWikiKeys(guildId);
    const resolvedKeys = [...new Set(keys.map(key => resolveWikiKey(guildId, key) || key))];
    const problems = [];
    for (const key of resolvedKeys) {
        if (alreadyRemoved.includes(key)) problems.push(`\`${catalogue[key]?.name || key}\` is already removed`);
        else if (!catalogue[key]) problems.push(`\`${key}\` does not exist`);
    }
    if (problems.length > 0) {
        return { error: `${problems.join("\n")}\n${formatWikiKeyList(guildId)}` };
    }

    const removed = resolvedKeys.filter(key => removeWiki(guildId, key));
    const failed = resolvedKeys.filter(key => !removed.includes(key));
    if (failed.length > 0) {
        return {
            error: `Could not remove: ${failed.map(key => `\`${key}\``).join(", ")}${removed.length > 0 ? ` (removed ${removed.length} other${removed.length === 1 ? "" : "s"})` : ""}.`,
            changed: removed.length > 0
        };
    }
    return {
        note: `Removed ${removed.length} wiki${removed.length === 1 ? "" : "s"}.`,
        changed: true
    };
}

function buildNoticePayload(text) {
    const container = new ContainerBuilder();
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
    return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

function buildResetConfirm() {
    const container = new ContainerBuilder();
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        "## Reset configuration\nThis deletes every saved setting for this server and goes back to `config.js` defaults."
    ));
    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`${RESET_ID}:confirm`).setLabel("Confirm reset").setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`${RESET_ID}:cancel`).setLabel("Cancel").setStyle(ButtonStyle.Secondary)
        )
    );
    return container;
}

async function handleAdminModal(interaction) {
    const rawId = interaction.customId.slice(MODAL_PREFIX.length);
    const separator = rawId.lastIndexOf(":");
    const type = separator === -1 ? rawId : rawId.slice(0, separator);
    const nonce = separator === -1 ? null : rawId.slice(separator + 1);
    const issued = nonce ? issuedModals.get(nonce) : null;

    // A modal opened directly by a slash command has no panel message to edit.
    const fromCommand = issued?.origin === "command";

    if (!fromCommand && !hasAdminAccess(interaction)) {
        return replyError(interaction, "You are not allowed to configure this bot.");
    }

    // reject forms that weren't opened here, or were opened in another server.
    if (nonce && (!issued || issued.type !== type || issued.guildId !== String(interaction.guildId || ""))) {
        return replyError(interaction, "This form is out of date or belongs to another server. Please reopen it from /panel.");
    }
    if (issued) issuedModals.delete(nonce);

    // acknowledge immediately so discord never shows "Bot didn't respond in time".
    // Command modals reply directly instead (there is no message to update).
    if (!fromCommand) await interaction.deferUpdate().catch(() => { });

    const guildId = interaction.guildId;
    const wasConfigured = isServerConfigured(guildId);
    const changed = [];
    let registrationChanged = false;
    let saveOk = true;
    let errorMessage = null;
    let successNote = null;
    let profileRollback = null;

    if (type === "profile") {
        const pfpFile = firstUploadedFile(interaction.fields, "pfp_file");
        const bannerFile = firstUploadedFile(interaction.fields, "banner_file");
        const removePfp = interaction.fields.getCheckbox("removePfp");
        const patch = {
            name: interaction.fields.getTextInputValue("name").trim(),
            bio: interaction.fields.getTextInputValue("bio").trim()
        };
        if (pfpFile) patch.pfp = pfpFile.url;
        else if (removePfp) patch.pfp = "";
        if (bannerFile) patch.banner = bannerFile.url;

        const previousProfile = getServerProfile(guildId);
        if (patch.name !== (previousProfile.name || "")) {
            const missing = await getMissingBotPermissions(interaction, [PermissionFlagsBits.ChangeNickname]);
            if (missing.length > 0) return denyAction(interaction, missing);
        }

        // restored if discord still rejects the profile update.
        profileRollback = {
            name: previousProfile.name,
            bio: previousProfile.bio,
            pfp: previousProfile.pfp,
            banner: previousProfile.banner
        };
        saveOk = setServerOverrides(guildId, patch);
        changed.push("name", "bio");
        if (removePfp || pfpFile) changed.push("pfp");
        if (bannerFile) changed.push("banner");
    } else if (type === "commands") {
        const selected = interaction.fields.getCheckboxGroup("commands");
        const commands = {};
        for (const name of getModalCommands(guildId)) commands[name] = selected.includes(name);
        saveOk = setServerOverrides(guildId, { commands });
        registrationChanged = true;
    } else if (type === "features") {
        const selected = interaction.fields.getCheckboxGroup("features");
        const features = {};
        for (const name of getAvailableFeatures(guildId)) features[name] = selected.includes(name);
        saveOk = setServerOverrides(guildId, { features });
        // /upload is only registered while the uploads feature is on.
        registrationChanged = true;
    } else if (type === "speedrun") {
        const selected = interaction.fields.getCheckboxGroup("speedrunGames");
        const available = SPEEDRUN_GAMES.map(game => game.value);
        const emojiId = normalizeEmojiId(interaction.fields.getTextInputValue("speedrunEmoji"));
        if (emojiId && !/^\d{17,20}$/.test(emojiId)) {
            errorMessage = "The emoji must be a custom emoji or its numeric ID.";
        } else {
            saveOk = setServerOverrides(guildId, {
                speedrunGames: available.filter(value => selected.includes(value)),
                speedrunEmoji: emojiId || null
            });
            registrationChanged = true;
        }
    } else if (type === "talkwatcher") {
        const talkChannelId = interaction.fields.getTextInputValue("talkChannelId").trim();
        const talkInterval = Number(interaction.fields.getTextInputValue("talkIntervalMinutes"));
        const talkWikis = interaction.fields.getStringSelectValues("talkWikis");
        if (talkChannelId && !/^\d{17,20}$/.test(talkChannelId)) {
            errorMessage = "The channel ID must be a numeric Discord ID (channel, forum post or thread).";
        } else if (!(talkInterval > 0)) {
            errorMessage = "The check interval must be a positive number of minutes.";
        } else if (talkInterval > MAX_INTERVAL_MINUTES) {
            errorMessage = `The check interval must be at most ${MAX_INTERVAL_MINUTES} minutes.`;
        } else if (talkChannelId) {
            // posting to a channel needs a webhook there.
            const missing = await getMissingBotPermissions(interaction, [PermissionFlagsBits.ManageWebhooks]);
            if (missing.length > 0) return denyAction(interaction, missing);
            saveOk = setServerOverrides(guildId, {
                talkChannelId,
                talkCheckIntervalMs: talkInterval * 60000,
                talkWikis: talkWikis.length > 0 ? talkWikis : null
            });
        } else {
            saveOk = setServerOverrides(guildId, {
                talkChannelId: null,
                talkCheckIntervalMs: talkInterval * 60000,
                talkWikis: talkWikis.length > 0 ? talkWikis : null
            });
        }
    } else if (type === "deletionwatcher") {
        const deletionChannelId = interaction.fields.getTextInputValue("deletionChannelId").trim();
        const deletionInterval = Number(interaction.fields.getTextInputValue("deletionIntervalMinutes"));
        const deletionWiki = interaction.fields.getStringSelectValues("deletionWiki")[0] || null;
        if (deletionChannelId && !/^\d{17,20}$/.test(deletionChannelId)) {
            errorMessage = "The channel ID must be a numeric Discord ID (channel, forum post or thread).";
        } else if (!(deletionInterval > 0)) {
            errorMessage = "The check interval must be a positive number of minutes.";
        } else if (deletionInterval > MAX_INTERVAL_MINUTES) {
            errorMessage = `The check interval must be at most ${MAX_INTERVAL_MINUTES} minutes.`;
        } else {
            saveOk = setServerOverrides(guildId, {
                deletionChannelId: deletionChannelId || null,
                deletionCheckIntervalMs: deletionInterval * 60000,
                deletionWiki: deletionWiki || null
            });
        }
    } else if (type === "upload") {
        const pending = Number(interaction.fields.getTextInputValue("pendingTtlMinutes"));
        const maxFile = Number(interaction.fields.getTextInputValue("maxFileMb"));
        const maxTotal = Number(interaction.fields.getTextInputValue("maxTotalMb"));
        const session = Number(interaction.fields.getTextInputValue("sessionTtlMinutes"));
        if ([pending, maxFile, maxTotal, session].some(value => !Number.isFinite(value) || value <= 0)) {
            errorMessage = "All upload values must be positive numbers.";
        } else if (maxFile > maxTotal) {
            errorMessage = "The max file size cannot be bigger than the max total size.";
        } else {
            saveOk = setServerOverrides(guildId, {
                upload: {
                    pendingTtlMs: pending * 60000,
                    maxFileBytes: maxFile * 1024 * 1024,
                    maxTotalBytes: maxTotal * 1024 * 1024,
                    sessionTtlMs: session * 60000
                }
            });
        }
    } else if (type === "tracker") {
        const frequency = Number(interaction.fields.getTextInputValue("frequency"));
        const selectedChannels = interaction.fields.getSelectedChannels("channels", false);
        const selectedRoles = interaction.fields.getSelectedRoles("role", false);
        const roleId = selectedRoles?.first?.()?.id || null;
        const selectedIds = [...(selectedChannels?.keys?.() || [])];
        const parsed = parseTrackerEntries(interaction.fields.getTextInputValue("universes").trim());

        if (parsed.error) {
            errorMessage = parsed.error;
        } else if (!(frequency > 0)) {
            errorMessage = "The visit milestone interval must be positive.";
        } else {
            const savedVisitRole = getServerConfig(guildId).visitPingRoleId || null;
            if (roleId && roleId !== savedVisitRole) {
                // pinging a non-mentionable role needs Mention Everyone.
                const role = interaction.guild?.roles?.cache?.get?.(roleId);
                if (!role?.mentionable) {
                    const missing = await getMissingBotPermissions(interaction, [PermissionFlagsBits.MentionEveryone]);
                    if (missing.length > 0) return denyAction(interaction, missing);
                }
            }

            const distribution = applyTrackerAspect(guildId, selectedIds, parsed.entries, "visit");
            saveOk = setServerOverrides(guildId, {
                visitPingRoleId: roleId,
                // channels not selected only stop visit posts, their update
                // routes stay untouched.
                tracker: { frequency, distribution, visitChannels: selectedIds }
            });
        }
    } else if (type === "updatetracker") {
        const pingAfterHours = Number(interaction.fields.getTextInputValue("pingAfterHours"));
        const selectedChannels = interaction.fields.getSelectedChannels("channels", false);
        const selectedRoles = interaction.fields.getSelectedRoles("role", false);
        const roleId = selectedRoles?.first?.()?.id || null;
        const selectedIds = [...(selectedChannels?.keys?.() || [])];
        const parsed = parseTrackerEntries(interaction.fields.getTextInputValue("universes").trim());

        if (parsed.error) {
            errorMessage = parsed.error;
        } else if (!(pingAfterHours >= 0)) {
            errorMessage = "Ping-after may not be negative.";
        } else {
            const currentRole = getServerConfig(guildId).trackerRoleId || null;
            if (roleId && roleId !== currentRole) {
                // pinging a non-mentionable role needs Mention Everyone.
                const role = interaction.guild?.roles?.cache?.get?.(roleId);
                if (!role?.mentionable) {
                    const missing = await getMissingBotPermissions(interaction, [PermissionFlagsBits.MentionEveryone]);
                    if (missing.length > 0) return denyAction(interaction, missing);
                }
            }

            const distribution = applyTrackerAspect(guildId, selectedIds, parsed.entries, "update");
            const patch = {
                tracker: { updatePingAfterMs: pingAfterHours * 3600000, distribution, updateChannels: selectedIds }
            };
            if (roleId !== currentRole) patch.trackerRoleId = roleId;
            saveOk = setServerOverrides(guildId, patch);
        }
    } else if (type === "eventtracker") {
        const visibility = interaction.fields.getTextInputValue("visibility").trim().toLowerCase();
        const graceDays = Number(interaction.fields.getTextInputValue("graceDays"));
        const intervalMinutes = Number(interaction.fields.getTextInputValue("intervalMinutes"));
        const selectedRoles = interaction.fields.getSelectedRoles("role", false);
        const roleId = selectedRoles?.first?.()?.id || null;
        const advancedInput = interaction.fields.getTextInputValue("advanced");
        const advancedResult = parseKeyValueLayout(advancedInput);
        const advanced = advancedResult.values || {};

        if (!["public", "private"].includes(visibility)) {
            errorMessage = "Visibility must be `public` or `private`.";
        } else if (!(intervalMinutes > 0) || !(graceDays >= 0)) {
            errorMessage = "Interval must be positive; grace may be 0.";
        } else if (intervalMinutes > MAX_INTERVAL_MINUTES) {
            errorMessage = `The check interval must be at most ${MAX_INTERVAL_MINUTES} minutes.`;
        } else if (advancedResult.error) {
            errorMessage = advancedResult.error;
        } else {
            const patch = {
                visibility,
                pastEventGraceDays: graceDays,
                intervalMs: intervalMinutes * 60000,
                roleId
            };

            if (advanced.lookaheadDays !== undefined && advanced.lookaheadDays !== 0 && advanced.lookaheadDays !== "000") {
                const value = Number(advanced.lookaheadDays);
                if (!(value > 0)) errorMessage = "lookaheadDays must be positive.";
                else patch.lookaheadDays = value;
            }
            if (!errorMessage && advanced.distribution !== undefined) {
                const distribution = advanced.distribution;
                const isEmpty = distribution && typeof distribution === "object" &&
                    !Array.isArray(distribution) && Object.keys(distribution).length === 0;
                const isPlaceholder = JSON.stringify(distribution) === JSON.stringify(PLACEHOLDER_DISTRIBUTION);

                if (!isEmpty && !isPlaceholder) {
                    if (!distribution || typeof distribution !== "object" || Array.isArray(distribution)) {
                        errorMessage = "distribution must be an object like { \"channelId\": [\"universeId\"] }.";
                    } else {
                        const invalid = Object.entries(distribution).find(([channelId, universes]) => {
                            const list = Array.isArray(universes) ? universes : [universes];
                            return !/^\d{17,20}$/.test(channelId) || list.length === 0 || list.some(entry => {
                                const id = entry && typeof entry === "object" ? entry.universeId : entry;
                                return !/^\d+$/.test(String(id));
                            });
                        });
                        if (invalid) errorMessage = `Invalid distribution entry \`${invalid[0]}\`.`;
                        else patch.distribution = distribution;
                    }
                }
            }
            if (!errorMessage && advanced.createDiscordEvents !== undefined) {
                if (typeof advanced.createDiscordEvents !== "boolean") {
                    errorMessage = "createDiscordEvents must be true or false.";
                } else {
                    patch.createDiscordEvents = advanced.createDiscordEvents;
                }
            }
            for (const key of ["fetchRetryAttempts", "requestStaggerMs", "maxPages"]) {
                if (errorMessage || advanced[key] === undefined || advanced[key] === "000") continue;
                const value = Number(advanced[key]);
                if (!Number.isFinite(value) || value < 0) errorMessage = `${key} must be a non-negative number.`;
                else patch[key] = value;
            }
            const advancedRole = advanced.roleID ?? advanced.roleId;
            const rolePlaceholder = advancedRole === undefined || advancedRole === 0 || advancedRole === "000";
            if (!errorMessage && !rolePlaceholder) {
                if (!/^\d{17,20}$/.test(String(advancedRole))) errorMessage = "roleID must be a numeric Discord role ID.";
                else patch.roleId = String(advancedRole);
            }
            if (!errorMessage) {
                // mirroring events as discord scheduled events needs these.
                const willCreate = patch.createDiscordEvents === undefined
                    ? getEventTrackerConfig(guildId).createDiscordEvents === true
                    : patch.createDiscordEvents === true;
                if (willCreate) {
                    const missing = await getMissingBotPermissions(interaction, [
                        PermissionFlagsBits.CreateEvents,
                        PermissionFlagsBits.ManageEvents
                    ]);
                    if (missing.length > 0) {
                        return denyAction(interaction, missing, `Advanced:\n\`\`\`\n${advancedInput.slice(0, 1200)}\n\`\`\``);
                    }
                }
                saveOk = setServerOverrides(guildId, { eventTracker: patch });
            }
        }
    } else if (type === "contribs") {
        const emojiId = normalizeEmojiId(interaction.fields.getTextInputValue("contribsEmoji"));
        if (emojiId && !/^\d{17,20}$/.test(emojiId)) {
            errorMessage = "The emoji must be a custom emoji or its numeric ID.";
        } else {
            saveOk = setServerOverrides(guildId, { contribsEmoji: emojiId || null });
        }
    } else if (type === "cosmetic") {
        const key = interaction.fields.getTextInputValue("cosmeticWiki").trim().toLowerCase();
        if (!getServerWikis(guildId)[key]) {
            errorMessage = `Unknown wiki key \`${key}\`.`;
        } else {
            saveOk = setServerOverrides(guildId, { cosmeticWiki: key });
        }
    } else if (type === "userlookup") {
        // validate the selections against the options this modal actually showed.
        const shown = userGroupSnapshots.get(nonce)
            || getUserGroupOptions(guildId).map(group => group.value);
        userGroupSnapshots.delete(nonce);

        const selected = [];
        for (let index = 0; index < shown.length; index += MAX_CHECKBOX_OPTIONS) {
            selected.push(...interaction.fields.getCheckboxGroup(`groups${index / MAX_CHECKBOX_OPTIONS}`));
        }

        const existingHidden = getUserLookupConfig(guildId).hiddenGroups;
        saveOk = setServerOverrides(guildId, {
            excludeImplicitGroups: interaction.fields.getCheckbox("excludeImplicit"),
            // keep hidden groups that aren't listed right now.
            hiddenGroups: [
                ...existingHidden.filter(group => !shown.includes(group)),
                ...shown.filter(group => !selected.includes(group))
            ]
        });
    } else if (type === "addwiki") {
        const raw = interaction.fields.getTextInputValue("wikiJson").trim();
        const parsedResult = parseJsonFragment(raw);
        let parsed = parsedResult.value;
        if (parsedResult.error) {
            errorMessage = parsedResult.error;
        }

        if (!errorMessage) {
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                errorMessage = "The JSON must be an object of wikiKey: { ... }.";
            } else {
                // drop the example entry when it was submitted unchanged.
                if (JSON.stringify(parsed["example-wiki"]) === JSON.stringify(ADD_WIKI_TEMPLATE["example-wiki"])) {
                    delete parsed["example-wiki"];
                }
                const entries = Object.entries(parsed);
                if (entries.length === 0) {
                    errorMessage = "The example wiki was left unchanged, so nothing was added. Edit the JSON first.";
                }

                // a "default": true entry, or the checkbox, marks the default wiki.
                let requestedDefault = entries.find(([, wiki]) => wiki && wiki.default === true)?.[0] || null;

                const catalogue = getServerWikis(guildId);
                const usedPrefixes = new Set(
                    Object.values(catalogue).map(wiki => String(wiki.prefix || "").toLowerCase())
                );

                for (const [key, wiki] of entries) {
                    if (errorMessage) break;
                    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(key)) {
                        errorMessage = `Invalid wiki key \`${key}\`: use lowercase letters, numbers or dashes.`;
                        break;
                    }
                    if (WIKIS[key]) {
                        errorMessage = `\`${key}\` is a built-in preset and cannot be changed from /admin.`;
                        break;
                    }
                    if (!wiki || typeof wiki !== "object" || Array.isArray(wiki)) {
                        errorMessage = `\`${key}\` must be an object.`;
                        break;
                    }
                    if (typeof wiki.name !== "string" || !wiki.name.trim()) {
                        errorMessage = `\`${key}\` needs a name.`;
                        break;
                    }
                    const baseUrl = String(wiki.baseUrl || "").trim().replace(/\/+$/, "");
                    const apiEndpoint = String(wiki.apiEndpoint || "").trim();
                    let articlePath = String(wiki.articlePath || "").trim();
                    if (articlePath && !articlePath.endsWith("/")) articlePath += "/";
                    if (![baseUrl, apiEndpoint, articlePath].every(isHttpUrl)) {
                        errorMessage = `\`${key}\`: baseUrl, apiEndpoint and articlePath must be http(s) URLs.`;
                        break;
                    }
                    const prefix = typeof wiki.prefix === "string" && wiki.prefix.trim()
                        ? wiki.prefix.trim()
                        : key;
                    if (usedPrefixes.has(prefix.toLowerCase())) {
                        errorMessage = `The prefix \`${prefix}\` is already used by another wiki in this server.`;
                        break;
                    }
                    usedPrefixes.add(prefix.toLowerCase());
                    wiki.baseUrl = baseUrl;
                    wiki.apiEndpoint = apiEndpoint;
                    wiki.articlePath = articlePath;
                    wiki.prefix = prefix;
                }

                if (!errorMessage) {
                    let added = 0;
                    const addedKeys = [];
                    for (const [key, wiki] of entries) {
                        if (!setCustomWiki(guildId, key, {
                            name: wiki.name.trim(),
                            baseUrl: wiki.baseUrl,
                            apiEndpoint: wiki.apiEndpoint,
                            articlePath: wiki.articlePath,
                            prefix: wiki.prefix,
                            ...(typeof wiki.emoji === "string" && wiki.emoji.trim() ? { emoji: wiki.emoji.trim() } : {})
                        })) {
                            saveOk = false;
                            break;
                        }
                        added++;
                        addedKeys.push(key);
                    }
                    registrationChanged = added > 0;
                    if (added > 0 && saveOk) successNote = `Added ${added} wiki${added === 1 ? "" : "s"}.`;

                    const setDefault = interaction.fields.getCheckbox("setDefault");
                    if (setDefault && !requestedDefault && addedKeys.length > 0) requestedDefault = addedKeys[0];
                    if (requestedDefault && saveOk) {
                        if (!setServerOverrides(guildId, { defaultWiki: requestedDefault })) saveOk = false;
                    }
                }
            }
        }
    } else if (type === "removewiki") {
        const keys = [...new Set(interaction.fields.getTextInputValue("wikiKey")
            .split(",")
            .map(key => key.trim().toLowerCase())
            .filter(Boolean))];

        if (keys.length === 0) {
            errorMessage = "At least one wiki key is required.";
        } else {
            const catalogue = getServerWikis(guildId);
            const alreadyRemoved = getRemovedWikiKeys(guildId);
            // accept the internal key or the wiki prefix.
            const resolvedKeys = [...new Set(keys.map(key => resolveWikiKey(guildId, key) || key))];
            const problems = [];
            for (const key of resolvedKeys) {
                if (alreadyRemoved.includes(key)) problems.push(`\`${key}\` is already removed`);
                else if (!catalogue[key]) problems.push(`\`${key}\` does not exist`);
            }

            if (problems.length > 0) {
                errorMessage = `${problems.join("\n")}\n${formatWikiKeyList(guildId)}`;
            } else {
                const removed = resolvedKeys.filter(key => removeWiki(guildId, key));
                registrationChanged = removed.length > 0;
                if (removed.length > 0) {
                    successNote = `Removed ${removed.length} wiki${removed.length === 1 ? "" : "s"}.`;
                }
            }
        }
    } else if (type === "wikiconfig") {
        const notes = [];
        const errors = [];

        // add and remove first, so the map/default can target the final list.
        const addValue = interaction.fields.getTextInputValue("wikiJson").trim();
        if (addValue && addValue !== ADD_WIKI_PREFILL) {
            const result = await applyNewWikis(guildId, addValue, false);
            if (result.error) errors.push(result.error);
            if (result.note) notes.push(result.note);
            if (result.changed) registrationChanged = true;
        }

        const removeValue = interaction.fields.getTextInputValue("wikiKey").trim();
        if (removeValue) {
            const result = applyRemovedWikis(guildId, removeValue);
            if (result.error) errors.push(result.error);
            if (result.note) notes.push(result.note);
            if (result.changed) registrationChanged = true;
        }

        const catalogue = getServerWikis(guildId);

        const defaultKey = interaction.fields.getStringSelectValues("defaultWiki")[0];
        if (defaultKey) {
            if (!catalogue[defaultKey]) errors.push(`Cannot set \`${defaultKey}\` as default: it is not available.`);
            else if (setServerOverrides(guildId, { defaultWiki: defaultKey })) notes.push(`Default wiki set to \`${defaultKey}\`.`);
            else errors.push("Could not save the default wiki.");
        }

        const mapValue = interaction.fields.getTextInputValue("wikiMap").trim();
        // only write when it changed; an emptied field clears the override.
        if (mapValue !== formatWikiMap(getServerWikiMap(guildId), guildId).trim()) {
            const result = applyWikiMapValue(guildId, mapValue, catalogue);
            if (result.error) errors.push(result.error);
            if (result.note) notes.push(result.note);
        }

        if (errors.length > 0) errorMessage = errors.join("\n");
        else successNote = notes.join(" ") || "Wiki configuration saved.";
    } else if (type === "export") {
        const selected = interaction.fields.getCheckboxGroup("exportSections");
        const saved = getSavedConfig(guildId);
        const filtered = {};
        for (const section of selected) {
            for (const key of EXPORT_SECTIONS[section]?.keys || []) {
                if (saved[key] !== undefined) filtered[key] = saved[key];
            }
        }
        if (Object.keys(filtered).length === 0) {
            return replyError(interaction, "Nothing selected has saved settings to export.");
        }
        const code = exportConfig(filtered);
        if (fromCommand) {
            return interaction.reply({ content: `\`\`\`\n${code}\n\`\`\``, flags: MessageFlags.Ephemeral }).catch(() => {});
        }
        return interaction.editReply({ components: [buildExportView(interaction.guild, code)] }).catch(() => {});
    } else if (type === "defaultwiki") {
        const key = interaction.fields.getStringSelectValues("defaultWiki")[0];
        saveOk = Boolean(key) && setServerOverrides(guildId, { defaultWiki: key });
    } else if (type === "wikimap") {
        const parsed = parseWikiMap(interaction.fields.getTextInputValue("wikiMap"));
        if (parsed.error) {
            errorMessage = parsed.error;
        } else {
            const catalogue = getServerWikis(guildId);
            const unknown = [...new Set(Object.values(parsed.map).filter(key => !catalogue[key]))];
            if (unknown.length > 0) {
                errorMessage = `Unknown wiki key(s): ${unknown.map(key => `\`${key}\``).join(", ")}. Add them with Add wiki first.`;
            } else {
                saveOk = setWikiMap(guildId, parsed.map);
            }
        }
    } else if (type === "permissions") {
        const roles = [...(interaction.fields.getSelectedRoles("interwikiRoles", false)?.keys?.() || [])];
        const users = [...(interaction.fields.getSelectedUsers("interwikiUsers", false)?.keys?.() || [])];
        // @everyone (the guild ID) or an empty selection means everyone; store
        // explicit empty lists so the decision can be exported.
        const everyone = roles.includes(String(guildId));
        saveOk = setServerOverrides(guildId, {
            interwikiRoles: everyone ? [] : roles,
            interwikiUsers: everyone ? [] : users
        });
    } else if (type === "import") {
        try {
            const imported = importConfig(interaction.fields.getTextInputValue("code"));
            saveOk = setServerOverrides(guildId, imported);
            if (saveOk) {
                registrationChanged = true;
                const count = Object.keys(imported).length;
                successNote = `Configuration imported (${count} setting${count === 1 ? "" : "s"}).`;
                // commands only register when they're enabled in the code.
                if (imported.commands === undefined) {
                    successNote += " The code had no command settings, so this server's defaults apply.";
                }
                for (const key of ["name", "bio", "pfp", "banner"]) {
                    if (key in imported) changed.push(key);
                }
            }
        } catch (error) {
            errorMessage = error.message;
        }
    } else {
        return;
    }

    if (errorMessage) {
        return replyError(interaction, errorMessage);
    }

    if (!saveOk) {
        return replySaveError(interaction);
    }

    if (registrationChanged || !wasConfigured) {
        const syncWarning = await syncGuildCommandsOrReport(interaction.guild);
        if (syncWarning) successNote = [successNote, syncWarning].filter(Boolean).join(" ");
    }

    let note = successNote;
    if (changed.length > 0) {
        try {
            await applyServerProfile(interaction.guild, changed);
        } catch (error) {
            console.warn("Failed to apply server profile:", error.message);
            if (type === "profile" && profileRollback && isPermissionError(error)) {
                // discord refused the change: restore the previous values.
                setServerOverrides(guildId, profileRollback);

                const attempted = [];
                if (changed.includes("name")) attempted.push("nickname");
                if (changed.includes("pfp")) attempted.push("server avatar");
                if (changed.includes("banner")) attempted.push("server banner");
                if (changed.includes("bio")) attempted.push("bio");

                const missing = await getMissingBotPermissions(interaction, [
                    PermissionFlagsBits.ChangeNickname,
                    PermissionFlagsBits.ManageNicknames
                ]);

                await refreshPanel(interaction);
                return replyError(interaction, [
                    `Discord rejected the profile update (${error.message}).`,
                    `Tried to change: ${attempted.join(", ") || "profile"}.`,
                    missing.length > 0
                        ? `The bot is missing: ${missing.map(label => `**${label}**`).join(", ")}.`
                        : "No profile permission looks missing, so Discord may be rate-limiting this change. Try again later.",
                    "Configure this action again."
                ].join("\n"));
            }
            note = `Saved, but Discord rejected the profile update: ${error.message}`;
        }
    }

    // the result is shown under the panel heading instead of replacing it.
    if (type === "profile") {
        return refreshPanel(interaction, note || "✅ Profile updated.");
    }

    return refreshPanel(interaction, note);
}

// returns true when the interaction belonged to the /admin panel.
async function handleAdminInteraction(interaction) {
    if (interaction.isChatInputCommand?.() && (interaction.commandName === "panel" || interaction.commandName === "setup")) {
        await handleAdminCommand(interaction);
        return true;
    }

    if (interaction.isModalSubmit?.() && interaction.customId.startsWith(MODAL_PREFIX)) {
        await handleAdminModal(interaction);
        return true;
    }

    if (interaction.isButton?.() && interaction.customId.startsWith(EDIT_PREFIX)) {
        if (!hasAdminAccess(interaction)) {
            await interaction.reply({ content: "You are not allowed to configure this bot.", flags: MessageFlags.Ephemeral }).catch(() => { });
            return true;
        }
        const type = interaction.customId.slice(EDIT_PREFIX.length);
        // refresh the group list in the background; the modal opens with the
        // cached or fallback options so it never misses the response deadline.
        if (type === "userlookup") loadUserGroups(interaction.guildId).catch(() => {});
        const modal = buildModal(type, interaction.guild);
        if (modal) await interaction.showModal(modal).catch(err => console.warn("Failed to show admin modal:", err.message));
        return true;
    }

    if (interaction.isButton?.() && interaction.customId === EXPORT_ID) {
        if (!hasAdminAccess(interaction)) return true;
        if (getExportableSections(interaction.guildId).length === 0) {
            await interaction.deferUpdate().catch(() => { });
            await refreshPanel(interaction, "Nothing to export yet: change a setting first.");
            return true;
        }
        const modal = buildModal("export", interaction.guild);
        if (modal) {
            await interaction.showModal(modal).catch(error =>
                console.warn("Failed to show the export modal:", error.message)
            );
        }
        return true;
    }

    if (interaction.isButton?.() && interaction.customId === BACK_ID) {
        if (!hasAdminAccess(interaction)) return true;
        await interaction.deferUpdate().catch(() => { });
        await refreshPanel(interaction);
        return true;
    }

    if (interaction.isButton?.() && interaction.customId === RESET_ID) {
        if (!hasAdminAccess(interaction)) return true;
        // keep the panel, then ask for confirmation in an ephemeral follow-up.
        await interaction.deferUpdate().catch(() => { });
        return interaction.followUp({
            components: [buildResetConfirm()],
            flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
        }).then(() => true).catch(() => true);
    }

    if (interaction.isButton?.() && interaction.customId === `${RESET_ID}:cancel`) {
        if (!hasAdminAccess(interaction)) return true;
        return interaction.update(buildNoticePayload("Reset cancelled.")).then(() => true).catch(() => true);
    }

    if (interaction.isButton?.() && interaction.customId === `${RESET_ID}:confirm`) {
        if (!hasAdminAccess(interaction)) return true;
        // acknowledge this interaction before the remote calls.
        await interaction.deferUpdate().catch(() => { });
        if (!resetServerOverrides(interaction.guildId)) {
            return interaction.followUp({ content: "Could not save your settings. Please try again later.", flags: MessageFlags.Ephemeral }).then(() => true).catch(() => true);
        }
        const notes = ["Reset to config.js defaults."];
        const syncWarning = await syncGuildCommandsOrReport(interaction.guild);
        if (syncWarning) notes.push(syncWarning);
        try {
            await applyServerProfile(interaction.guild, ["name", "bio", "pfp", "banner"]);
        } catch (error) {
            console.warn("Failed to apply server profile:", error.message);
            notes.push(`Could not apply the default profile: ${error.message}`);
        }
        // replace the confirmation with the panel built from the reset values.
        return interaction.editReply(buildPanelPayload(interaction.guild, { note: notes.join(" ") })).then(() => true).catch(() => true);
    }

    if (interaction.isStringSelectMenu?.() && [CONFIG_SELECT, MISC_SELECT].includes(interaction.customId)) {
        if (!hasAdminAccess(interaction)) return true;
        const type = interaction.values[0];
        if (!type) {
            // nothing selected: still acknowledge so discord doesn't time out.
            await interaction.deferUpdate().catch(() => {});
            return true;
        }
        // the group list comes from the wiki, but a cold lookup must never delay
        // the modal: fall back to cached/default options after a short wait.
        if (type === "userlookup") {
            await Promise.race([
                loadUserGroups(interaction.guildId),
                new Promise(resolve => {
                    const timer = setTimeout(resolve, 1500);
                    timer.unref?.();
                })
            ]);
        }
        const modal = buildModal(type, interaction.guild);
        if (modal) {
            await interaction.showModal(modal).catch(error =>
                console.warn("Failed to show admin modal:", error.message)
            );
        }
        return true;
    }

    return false;
}

module.exports = { handleAdminInteraction, buildPanel, buildModal };
