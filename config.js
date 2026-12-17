// --- WIKI CONFIGURATION ---
// @deprecated Servers are configured with /setup. This file is
// kept only for deployment-level defaults and values that cannot be per-server
// (built-in wiki presets, channel mapping, tracker universes, server locks).
const BOT_NAME = "4wiki";

// Wiki presets. Each entry is one wiki the bot can talk to. Which presets a
// server uses is configured per server in `editMe` below (and via /setup).
const WIKIS = {
    // Wikipedia (the default wiki when a server has not chosen one)
    "wikipedia-en": {
        name: "English Wikipedia",
        baseUrl: "https://en.wikipedia.org",
        apiEndpoint: "https://en.wikipedia.org/w/api.php",
        articlePath: "https://en.wikipedia.org/wiki/",
        prefix: "wikipedia",
        default: true
    }
};

// Map a channel or category ID to a wiki.
const WIKI_MAP = {
    "ID": "wiki-key"
};

// Enable or disable slash commands globally. Disabled commands are not
// registered with Discord. Servers can turn individual commands off/on with
// `editMe` below or with /setup.
const COMMANDS = {
    speedrun: false,
    contribs: false,
    wiki: true,
    parse: false,
    user: false,
    random: false,
    cosmetic: false,
    setup: true,
    upload: false
};

// Background features. Servers can override these with `editMe` or /setup.
// Only inline text is on by default; everything else is enabled per server.
const FEATURES = {
    inlineText: true,
    visitTracker: false,
    eventTracker: false,
    discordEvents: false,
    deletionWatch: false,
    talkWatch: false,
    uploads: false
};

// /speedrun presets. Each preset groups the speedrun subcommands it covers.
const SPEEDRUN_PRESETS = {
    conecorp: {
        label: "CONECORP",
        subcommands: ["sb64", "sr", "abj"]
    },
    "untitled-tag-game": {
        label: "untitled tag game",
        subcommands: ["utg", "ufg"]
    }
};

// User IDs allowed to use /setup even without Manage Server.
const ADMIN_USER_IDS = ["538674236127182866"];

// Settings saved by /setup live in data/server-config.json. A copy is written
// to backups/ on startup and every `intervalMs`, keeping `retention` files.
// The newest readable backup is restored automatically if the data file is
// missing or corrupt.
const CONFIG_BACKUP = {
    intervalMs: 12 * 60 * 60 * 1000, // 12 hours
    // After /setup edits, back up once the server has been idle this long.
    debounceMs: 2 * 60 * 1000,
    retention: 30
};

// --- PER-SERVER CONFIGURATION ---
// Keyed by Discord server (guild) ID. `default` applies to every server.
// Anything saved with /setup is stored in data/server-config.json and takes
// precedence over this object.
//
// Each entry may set:
//   name, pfp, bio, banner  - the bot's server profile (applied with editMe)
//   defaultWiki            - wiki preset used when nothing else says otherwise
//   wikis                  - wiki presets enabled in this server (null = all)
//   customWikis            - extra wiki presets for this server (added by /setup)
//   wikiMap                - channel/category ID -> wiki key (replaces WIKI_MAP)
//   commands               - { commandName: true/false }
//   features               - { featureName: true/false }
//   speedrunPresets        - ["conecorp"] (a { presetName: true/false } map also works)
//   speedrunEmoji          - custom emoji ID for /speedrun buttons
//   contribsEmoji          - custom emoji ID for /contribs score lists
//   trackerRoleId          - role pinged by the Roblox tracker in this server
//   deletionChannelId      - deletion watcher channel (falls back to config.js)
//   deletionWiki           - wiki the deletion watcher reads (falls back to DELETION_WIKI)
//   talkChannelId          - talk page watcher channel (falls back to config.js)
//   excludeImplicitGroups  - hide implicit MediaWiki groups from /user
//   hiddenGroups           - MediaWiki groups not shown in /user
//   interwikiRoles         - role IDs allowed to use interwiki links
//   interwikiUsers         - user IDs allowed to use interwiki links
const editMe = {
    default: {
        name: "",
        pfp: "",
        bio: "",
        banner: "",
        defaultWiki: null,
        wikis: null,
        customWikis: {},
        commands: {},
        features: {},
        speedrunPresets: [""],
        speedrunEmoji: null,
        trackerRoleId: null,
        deletionChannelId: null,
        talkChannelId: null
    },

    // DOORS Wiki server (/upload, deletion watcher, talk watcher)
    "1018420500839530536": {
        name: "DOORS Wiki",
        defaultWiki: "doors-en",
        wikis: [
            "doors-en", "doors-zh", "doors-pt-br", "doors-fr",
            "doors-pl", "doors-de", "doors-ru"
        ],
        commands: {
            upload: true
        }
    },

    // untitled tag game server (/cosmetic, Roblox trackers)
    "996487363624710356": {
        name: "untitled tag game",
        defaultWiki: "untitled-tag-game",
        wikis: ["untitled-tag-game", "untitled-farming-game"],
        commands: {
            cosmetic: true
        },
        speedrunPresets: ["untitled-tag-game"],
        trackerRoleId: "1360880411114209340"
    }
};

// --- UPLOAD (fih) ---
// /upload is exclusive to this server.
const UPLOAD = {
    guildId: "1018420500839530536",
    pendingTtlMs: 15 * 60 * 1000,
    maxFileBytes: 100 * 1024 * 1024,
    maxTotalBytes: 200 * 1024 * 1024,
    sessionTtlMs: 10 * 60 * 1000
};

// --- COSMETIC (derik) ---
// /cosmetic is exclusive to this server.
const COSMETIC = {
    guildId: "996487363624710356"
};

// --- ROBLOX TRACKER (derik + fih) ---
// The tracker shares the Discord client. `distribution` maps a Discord channel
// to one or more Roblox universe IDs; an entry may be an object such as
// { universeId: "123", ping: false, frequency: 1000000000 }. `guildId` limits
// tracker announcements and Discord scheduled events to that server.
const TRACKER = {
    guildId: "996487363624710356",
    roleId: "1360880411114209340",
    distribution: {
        // derik's games
        "1061009952199692410": [
            "4864117649", // utg recode
            "3202699936", // utg legacy
            "5581729181", // ufg
            { universeId: "5752062456", ping: false }
        ],
        // fih's game
        "1018420502286581812": [
            { universeId: "2440500124", frequency: 1000000000 }
        ]
    },
    frequency: 500000,
    updateBatchWindowMs: 5 * 60 * 1000,
    updatePingAfterMs: 24 * 60 * 60 * 1000,
    intervalMs: 3 * 60 * 1000
};

// Event tracker. It polls Roblox's public virtual-events endpoint and posts
// Discord Components V2 announcements.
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

// --- WATCHERS (fih) ---
// Posts newly added candidates from Category:Candidates_for_deletion.
const DELETION_CHANNEL_ID = "1021805956344066129";
const DELETION_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const DELETION_ROLE_PING = "<@&1570491422321148044>";
const DELETION_WIKI = "doors-en";

// Posts newly created talk-page topics through a webhook.
const TALK_CHANNEL_ID = "1018420502286581817";
const TALK_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const TALK_WIKI = "doors-en";

const INLINE_TEXT = true;

const EMOJIS = {
    speedrun: "1477323785366540439",
    contribs: "1472433775593000961"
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
