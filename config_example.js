// Copy this file to config.js and replace the example values.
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
    config: true,
    upload: true
};

// Background features. Servers can override these with editMe or /admin.
const FEATURES = {
    inlineText: true,
    visitTracker: false,
    eventTracker: false,
    discordEvents: false,
    deletionWatch: true,
    talkWatch: true,
    uploads: true
};

// /speedrun presets: each preset groups the subcommands it covers.
const SPEEDRUN_PRESETS = {
    conecorp: { label: "CONECORP", subcommands: ["sb64", "sr", "abj"] },
    "untitled-tag-game": { label: "untitled tag game", subcommands: ["utg", "ufg"] }
};

// Users allowed to use /admin and /config (in addition to MANAGE_SERVER).
const ADMIN_USER_IDS = ["538674236127182866"];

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
        commands: {},      // { commandName: true/false }
        features: {},      // { featureName: true/false }
        speedrunPresets: {}, // { presetName: true/false }
        trackerRoleId: null  // role pinged by the Roblox tracker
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
const STATUS_INTERVAL_MS = 5 * 60 * 1000;
const PAGE_CACHE_MS = 30 * 60 * 1000;
const NOT_FOUND_DELETE_MS = 5000;

// --- DISCORD STATUSES ---
const STATUS_OPTIONS = [
    { type: 4, text: "your wiki" },
];

module.exports = {
    BOT_NAME,
    WIKIS,
    WIKI_MAP: typeof WIKI_MAP !== "undefined" ? WIKI_MAP : undefined,
    COMMANDS,
    FEATURES,
    SPEEDRUN_PRESETS,
    ADMIN_USER_IDS,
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
    STATUS_INTERVAL_MS,
    PAGE_CACHE_MS,
    NOT_FOUND_DELETE_MS,
    STATUS_OPTIONS
};
