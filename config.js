// --- wiki configuration ---
// @deprecated servers are configured with /panel. this file is
// kept only for deployment-level defaults and values that can't be per-server
// (built-in wiki presets, channel mapping, tracker universes, server locks).
const BOT_NAME = "4wiki";

// wiki presets. each entry is one wiki the bot can talk to. which presets a
// server uses is configured per server in `editMe` below (and via /panel).
const WIKIS = {
    // wikipedia (the default wiki when a server hasn't chosen one)
    "wikipedia-en": {
        name: "English Wikipedia",
        baseUrl: "https://en.wikipedia.org",
        apiEndpoint: "https://en.wikipedia.org/w/api.php",
        articlePath: "https://en.wikipedia.org/wiki/",
        prefix: "wikipedia",
        default: true
    }
};

// map a channel or category id to a wiki.
const WIKI_MAP = {
    "ID": "wiki-key"
};

// enable or disable slash commands globally. disabled commands are not
// registered with discord. servers can turn individual commands off/on with
// `editMe` below or with /panel.
const COMMANDS = {
    speedrun: false,
    contribs: false,
    wiki: true,
    game: true,
    parse: false,
    user: false,
    random: false,
    cosmetic: false,
    panel: true,
    upload: false
};

// background features. servers can override these with `editMe` or /panel.
// only inline text is on by default; everything else is enabled per server.
const FEATURES = {
    inlineText: true,
    visitTracker: false,
    eventTracker: false,
    discordEvents: false,
    deletionWatch: false,
    talkWatch: false,
    uploads: false,
    contributionScores: true
};

// user ids allowed to use /panel even without Manage Server.
const ADMIN_USER_IDS = ["538674236127182866"];

// settings saved by /panel live in data/server-config.json. a copy is written
// to backups/ on startup and every `intervalMs`, keeping `retention` files.
// the newest readable backup is restored automatically if the data file is
// missing or corrupt.
const CONFIG_BACKUP = {
    intervalMs: 12 * 60 * 60 * 1000, // 12 hours
    // after /panel edits, back up once the server has been idle this long.
    debounceMs: 2 * 60 * 1000,
    retention: 30
};

// --- per-server configuration ---
// keyed by discord server (guild) id. `default` applies to every server.
// anything saved with /panel is stored in data/server-config.json and takes
// precedence over this object.
//
// each entry may set:
//   name, pfp, bio, banner  - the bot's server profile (applied with editMe)
//   defaultWiki            - wiki preset used when nothing else says otherwise
//   wikis                  - wiki presets enabled in this server (null = all)
//   customWikis            - extra wiki presets for this server (added by /panel)
//   wikiMap                - channel/category ID -> wiki key (replaces WIKI_MAP)
//   commands               - { commandName: true/false }
//   features               - { featureName: true/false }
//   speedrunGames          - ["sb64", "sr", "abj"] games shown in /speedrun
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
        speedrunEmoji: null,
        trackerRoleId: null,
        deletionChannelId: null,
        talkChannelId: null
    },

    // doors wiki server (/upload, deletion watcher, talk watcher)
    "1018420500839530536": {
        name: "DOORS Wiki",
        commands: {
            upload: true
        }
    },

    // untitled tag game server (/cosmetic, roblox trackers)
    "996487363624710356": {
        name: "untitled tag game",
        commands: {
            cosmetic: true
        },
        trackerRoleId: "1360880411114209340"
    }
};

// --- upload (fih) ---
// /upload is exclusive to this server.
const UPLOAD = {
    guildId: "1018420500839530536",
    pendingTtlMs: 15 * 60 * 1000,
    maxFileBytes: 100 * 1024 * 1024,
    maxTotalBytes: 200 * 1024 * 1024,
    sessionTtlMs: 10 * 60 * 1000
};

// --- cosmetic (derik) ---
// /cosmetic is exclusive to this server.
const COSMETIC = {
    guildId: "996487363624710356"
};

// --- roblox tracker (derik + fih) ---
// the tracker shares the discord client. `distribution` maps a discord channel
// to one or more roblox universe ids; an entry may be an object such as
// { universeId: "123", ping: false, frequency: 1000000000 }. `guildId` limits
// tracker announcements and discord scheduled events to that server.
const TRACKER = {
    guildId: "996487363624710356",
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
    updatePingAfterMs: 2 * 60 * 60 * 1000,
    intervalMs: 3 * 60 * 1000
};

// event tracker. it polls roblox's public virtual-events endpoint and posts
// discord components v2 announcements.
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

// --- watchers (fih) ---
// posts newly added candidates from Category:Candidates_for_deletion.
const DELETION_CHANNEL_ID = "1021805956344066129";
const DELETION_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const DELETION_ROLE_PING = "<@&1570491422321148044>";
const DELETION_WIKI = "doors-en";

// posts newly created talk-page topics through a webhook.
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
