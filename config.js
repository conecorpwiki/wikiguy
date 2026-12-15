// --- WIKI CONFIGURATION ---
const BOT_NAME = "Wiki Guy";

// Wiki presets. Each entry is one wiki the bot can talk to. Which presets a
// server uses is configured per server in `editMe` below (and via /admin).
const WIKIS = {
    // CONECORP
    "super-blox-64": {
        name: "SUPER BLOX 64!",
        game: "CONECORP",
        baseUrl: "https://sb64.conecorp.cc",
        apiEndpoint: "https://sb64.conecorp.cc/w/api.php",
        articlePath: "https://sb64.conecorp.cc/",
        prefix: "sb64",
        emoji: "1472436401680158741"
    },
    "superstar-racers": {
        name: "Superstar Racers",
        game: "CONECORP",
        baseUrl: "https://sr.conecorp.cc",
        apiEndpoint: "https://sr.conecorp.cc/w/api.php",
        articlePath: "https://sr.conecorp.cc/",
        prefix: "sr",
        emoji: "1472436382998728714",
        default: true
    },
    "a-blocks-journey": {
        name: "A Block's Journey",
        game: "CONECORP",
        baseUrl: "https://abj.conecorp.cc",
        apiEndpoint: "https://abj.conecorp.cc/w/api.php",
        articlePath: "https://abj.conecorp.cc/",
        prefix: "abj",
        emoji: "1472436415760568460"
    },

    // untitled tag game / untitled farming game (from derik)
    "untitled-tag-game": {
        name: "untitled tag game",
        game: "untitled tag game",
        baseUrl: "https://tagging.wiki",
        apiEndpoint: "https://tagging.wiki/w/api.php",
        articlePath: "https://tagging.wiki/",
        prefix: "utg",
        emoji: "1488793151027155017"
    },
    "untitled-farming-game": {
        name: "untitled farming game",
        game: "untitled tag game",
        baseUrl: "https://farm.miraheze.org",
        apiEndpoint: "https://farm.miraheze.org/w/api.php",
        articlePath: "https://farm.miraheze.org/",
        prefix: "ufg",
        emoji: "1538200099190997153"
    },

    // Horrific Housing (from hhbot)
    "hh-wiki": {
        name: "Horrific Housing",
        game: "Horrific Housing",
        baseUrl: "https://housing.miraheze.org",
        apiEndpoint: "https://housing.miraheze.org/w/api.php",
        articlePath: "https://housing.miraheze.org/wiki/",
        prefix: "hh",
        emoji: "1539215118397739069"
    },

    // DOORS Wiki languages (from fih)
    "doors-en": {
        name: "DOORS Wiki",
        game: "DOORS",
        baseUrl: "https://doorsgame.wiki",
        apiEndpoint: "https://doorsgame.wiki/w/api.php",
        articlePath: "https://doorsgame.wiki/",
        prefix: "en",
        emoji: "1557256172782878780"
    },
    "doors-zh": {
        name: "Chinese DOORS Wiki",
        game: "DOORS",
        baseUrl: "https://zh.doorsgame.wiki",
        apiEndpoint: "https://zh.doorsgame.wiki/w/api.php",
        articlePath: "https://zh.doorsgame.wiki/",
        prefix: "zh",
        emoji: "1581356572523896982"
    },
    "doors-pt-br": {
        name: "Portuguese DOORS Wiki",
        game: "DOORS",
        baseUrl: "https://pt-br.doorsgame.wiki",
        apiEndpoint: "https://pt-br.doorsgame.wiki/w/api.php",
        articlePath: "https://pt-br.doorsgame.wiki/",
        prefix: "pt-br",
        emoji: "1581356569222717591"
    },
    "doors-fr": {
        name: "French DOORS Wiki",
        game: "DOORS",
        baseUrl: "https://fr.doorsgame.wiki",
        apiEndpoint: "https://fr.doorsgame.wiki/w/api.php",
        articlePath: "https://fr.doorsgame.wiki/",
        prefix: "fr"
    },
    "doors-pl": {
        name: "Polish DOORS Wiki",
        game: "DOORS",
        baseUrl: "https://pl.doorsgame.wiki",
        apiEndpoint: "https://pl.doorsgame.wiki/w/api.php",
        articlePath: "https://pl.doorsgame.wiki/",
        prefix: "pl"
    },
    "doors-de": {
        name: "German DOORS Wiki",
        game: "DOORS",
        baseUrl: "https://de.doorsgame.wiki",
        apiEndpoint: "https://de.doorsgame.wiki/w/api.php",
        articlePath: "https://de.doorsgame.wiki/",
        prefix: "de"
    },
    "doors-ru": {
        name: "Russian DOORS Wiki",
        game: "DOORS",
        baseUrl: "https://ru.doorsgame.wiki",
        apiEndpoint: "https://ru.doorsgame.wiki/w/api.php",
        articlePath: "https://ru.doorsgame.wiki/",
        prefix: "ru"
    }
};

// Map a channel or category ID to a wiki.
const WIKI_MAP = {
    "1286781988669231166": "super-blox-64",
    "1389381096436793484": "superstar-racers",
    "1454904248943771748": "a-blocks-journey",
    "1335895166292332585": "untitled-farming-game",
    "1018420502286581815": "doors-en",
    "1581110918295720158": "doors-zh",
    "1581111152950124615": "doors-pt-br",
    "1581111306998784040": "doors-fr",
    "1581111429992423604": "doors-pl",
    "1581111522585874562": "doors-de",
    "1581347560524619937": "doors-ru"
};

// Enable or disable slash commands globally. Disabled commands are not
// registered with Discord. Servers can turn individual commands off/on with
// `editMe` below or with /admin.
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

// Background features. Servers can override these with `editMe` or /admin.
// The Roblox trackers are off by default.
const FEATURES = {
    inlineText: true,
    visitTracker: false,
    eventTracker: false,
    discordEvents: false,
    deletionWatch: true,
    talkWatch: true,
    uploads: true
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

// Users allowed to use /admin and /config (in addition to MANAGE_SERVER).
const ADMIN_USER_IDS = ["538674236127182866"];

// --- PER-SERVER CONFIGURATION ---
// Keyed by Discord server (guild) ID. `default` applies to every server.
// Anything saved with /admin is stored in data/server-config.json and takes
// precedence over this object.
//
// Each entry may set:
//   name, pfp, bio, banner  - the bot's server profile (applied with editMe)
//   defaultWiki            - wiki preset used when nothing else says otherwise
//   wikis                  - wiki presets enabled in this server (null = all)
//   commands               - { commandName: true/false }
//   features               - { featureName: true/false }
//   speedrunPresets        - { presetName: true/false }
//   trackerRoleId          - role pinged by the Roblox tracker in this server
const editMe = {
    default: {
        name: "",
        pfp: "",
        bio: "",
        banner: "",
        defaultWiki: null,
        wikis: null,
        commands: {},
        features: {
            visitTracker: false,
            eventTracker: false,
            discordEvents: false
        },
        speedrunPresets: {
            conecorp: true,
            "untitled-tag-game": false
        },
        trackerRoleId: null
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
        },
        features: {
            uploads: true,
            deletionWatch: true,
            talkWatch: true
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
        features: {
            visitTracker: false,
            eventTracker: false,
            discordEvents: false
        },
        speedrunPresets: {
            conecorp: true,
            "untitled-tag-game": true
        },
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

const STATUS_INTERVAL_MS = 5 * 60 * 1000;
const PAGE_CACHE_MS = 30 * 60 * 1000;
const NOT_FOUND_DELETE_MS = 5000;

// --- DISCORD STATUSES ---
const STATUS_OPTIONS = [
    { type: 4, text: "just send [[a page]] or {{:a page}}!" },
    { type: 4, text: "use [[sb64:page]] for SUPER BLOX 64! embedding" },
    { type: 4, text: "use [[sr:Page]] for Superstar Racers embedding" },
    { type: 4, text: "use [[abj:Page]] for A Block's Journey embedding" },
    { type: 4, text: "use [[utg:Page]] for untitled tag game embedding" },
    { type: 4, text: "use [[ufg:Page]] for untitled farming game embedding" },
    { type: 4, text: "use [[hh:Page]] for Horrific Housing embedding" },
    { type: 4, text: "use [[en:Page]] for DOORS Wiki embedding" },
    { type: 4, text: "abj.conecorp.cc" },
    { type: 4, text: "sr.conecorp.cc" },
    { type: 4, text: "sb64.conecorp.cc" },
    { type: 4, text: "tagging.wiki" },
    { type: 4, text: "farm.miraheze.org" },
    { type: 4, text: "housing.miraheze.org" },
    { type: 4, text: "doorsgame.wiki" },
    { type: 0, text: "SUPER BLOX 64!" },
    { type: 0, text: "Superstar Racers" },
    { type: 0, text: "A Block's Journey" },
    { type: 0, text: "untitled tag game" },
    { type: 0, text: "Horrific Housing" },
    { type: 0, text: "DOORS" },
    { type: 5, text: "SUPER BLOX 64!" },
    { type: 5, text: "Superstar Racers" },
    { type: 5, text: "A Block's Journey" },
    { type: 5, text: "untitled tag game" },
    { type: 5, text: "DOORS" },
    { type: 3, text: "A Block's Journey teaser trailer" },
    { type: 4, text: "don't use fandom!" },
    { type: 4, text: "edit your message and my embed will too!" },
    { type: 4, text: "react with :wastebasket: on my messages & i'll delete!" }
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
