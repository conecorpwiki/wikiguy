// @deprecated Servers are configured with /admin now. Copy this file to
// config.js only when self-hosting and you want deployment-level defaults.
// --- WIKI CONFIGURATION ---
const BOT_NAME = "";

// Wiki presets. Each entry is one wiki the bot can talk to.
const WIKIS = {
    "example-wiki": {
        name: "Example Wiki",
        game: "Example",
        baseUrl: "https://example.com",
        apiEndpoint: "https://example.com/w/api.php",
        articlePath: "https://example.com/",
        prefix: "example",
        default: true
    }
};

// optional: map channel or category IDs to a wiki.
const WIKI_MAP = undefined;

// Enable or disable slash commands globally. Servers can override individual
// commands with editMe below or with /admin.
const COMMANDS = {
    speedrun: true,
    contribs: true,
    wiki: true,
    parse: true,
    user: true,
    random: true,
    cosmetic: true,
    admin: true,
    upload: true
};

// Background features. Servers can override these with editMe or /admin.
const FEATURES = {
    inlineText: true,
    visitTracker: false,
    eventTracker: false,
    discordEvents: false,
    deletionWatch: false,
    talkWatch: false,
    uploads: false
};

// /speedrun presets: each preset groups the subcommands it covers.
const SPEEDRUN_PRESETS = {
    conecorp: { label: "CONECORP", subcommands: ["sb64", "sr", "abj"] },
    "untitled-tag-game": { label: "untitled tag game", subcommands: ["utg", "ufg"] }
};

// Users allowed to use /admin (in addition to MANAGE_SERVER).
const ADMIN_USER_IDS = ["538674236127182866"];

// /admin settings are stored in data/server-config.json and backed up to
// backups/ on startup and every intervalMs (12 hours by default).
const CONFIG_BACKUP = {
    intervalMs: 12 * 60 * 60 * 1000,
    debounceMs: 2 * 60 * 1000,
    retention: 30
};

// Per-server configuration, keyed by Discord server ID. `default` applies to
// every server. Values saved with /admin override this object.
const editMe = {
    default: {
        name: "",     // bot nickname in the server
        pfp: "",      // server avatar image URL
        bio: "",      // server "about me"
        banner: "",   // server banner image URL
        defaultWiki: null, // wiki preset used when nothing else matches
        wikis: null,       // enabled wiki presets (null = all)
        customWikis: {},   // extra wiki presets added with /admin
        wikiMap: null,     // channel ID -> wiki key (null = use WIKI_MAP)
        commands: {},      // { commandName: true/false }
        features: {},      // { featureName: true/false }
        speedrunPresets: [], // ["conecorp"] or { presetName: true/false }
        speedrunEmoji: null, // custom emoji ID for /speedrun buttons
        trackerRoleId: null, // role pinged by the Roblox tracker
        deletionChannelId: null, // falls back to DELETION_CHANNEL_ID
        talkChannelId: null     // falls back to TALK_CHANNEL_ID
    },
    // "123456789012345678": {
    //     name: "My Bot",
    //     defaultWiki: "example-wiki",
    //     wikis: ["example-wiki"]
    // }
};

// /upload is exclusive to this server.
const UPLOAD = {
    guildId: "1018420500839530536",
    pendingTtlMs: 15 * 60 * 1000,
    maxFileBytes: 100 * 1024 * 1024,
    maxTotalBytes: 200 * 1024 * 1024,
    sessionTtlMs: 10 * 60 * 1000
};

// /cosmetic is exclusive to this server.
const COSMETIC = {
    guildId: "996487363624710356"
};

// Roblox tracker. `distribution` maps a Discord channel to one or more Roblox
// universe IDs; entries may be objects with `ping: false` or a `frequency`.
const TRACKER = {
    guildId: "996487363624710356",
    roleId: "DISCORD_ROLE_ID",
    distribution: {
        "DISCORD_CHANNEL_ID": ["ROBLOX_UNIVERSE_ID"]
    },
    frequency: 500000,
    updateBatchWindowMs: 5 * 60 * 1000,
    updatePingAfterMs: 24 * 60 * 60 * 1000,
    intervalMs: 3 * 60 * 1000
};

// Roblox experience-event tracker.
const EVENT_TRACKER = {
    enabled: true,
    visibility: "public",
    lookaheadDays: 365,
    pastEventGraceDays: 7,
    intervalMs: 5 * 60 * 1000,
    maxPages: 10,
    fetchRetryAttempts: 3,
    requestStaggerMs: 750
};

// Deletion-candidate watcher (fih). Set the channel to "" to disable it.
const DELETION_CHANNEL_ID = "";
const DELETION_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const DELETION_ROLE_PING = "";
const DELETION_WIKI = "example-wiki";

// Talk-page watcher (fih). Set the channel to "" to disable it.
const TALK_CHANNEL_ID = "";
const TALK_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const TALK_WIKI = "example-wiki";

// Enable or disable inline wiki syntax such as [[Page]] and {{Template}}.
const INLINE_TEXT = true;

const EMOJIS = {
    speedrun: "",
    contribs: ""
};
const WEB_SERVER = true;
const PAGE_CACHE_MS = 30 * 60 * 1000;
const NOT_FOUND_DELETE_MS = 5000;

module.exports = {
    BOT_NAME,
    WIKIS,
    WIKI_MAP: typeof WIKI_MAP !== "undefined" ? WIKI_MAP : undefined,
    COMMANDS,
    FEATURES,
    SPEEDRUN_PRESETS,
    ADMIN_USER_IDS,
    CONFIG_BACKUP,
    editMe,
    UPLOAD,
    COSMETIC,
    TRACKER,
    EVENT_TRACKER,
    DELETION_CHANNEL_ID,
    DELETION_CHECK_INTERVAL_MS,
    DELETION_ROLE_PING,
    DELETION_WIKI,
    TALK_CHANNEL_ID,
    TALK_CHECK_INTERVAL_MS,
    TALK_WIKI,
    INLINE_TEXT,
    EMOJIS,
    WEB_SERVER,
    PAGE_CACHE_MS,
    NOT_FOUND_DELETE_MS
};
