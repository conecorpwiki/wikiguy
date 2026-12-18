const crypto = require("crypto");
const zlib = require("zlib");

// a configuration code is a self-contained snapshot:
//   WGC1.<deflated base64url JSON>.<checksum>
// because the settings are embedded in the code itself, changing the exporting
// server's configuration later never changes an already exported code.
const CODE_PREFIX = "WGC1";
const CODE_VERSION = 2;
const MAX_CODE_LENGTH = 20000;

// short keys keep the payload small; the code is compressed afterwards anyway.
const SHORT_KEYS = {
    name: "n",
    bio: "b",
    pfp: "p",
    banner: "bn",
    defaultWiki: "d",
    wikis: "w",
    customWikis: "cw",
    wikiMap: "wm",
    commands: "c",
    features: "f",
    trackerRoleId: "tr",
    deletionChannelId: "dc",
    talkChannelId: "tc",
    upload: "u",
    tracker: "t",
    eventTracker: "e",
    cosmeticWiki: "ck",
    contribsEmoji: "co",
    deletionWiki: "dw",
    speedrunEmoji: "se",
    speedrunGames: "sg",
    removedWikis: "rw",
    deletionCheckIntervalMs: "di",
    talkCheckIntervalMs: "ti",
    talkWikis: "tw",
    excludeImplicitGroups: "ei",
    hiddenGroups: "hg",
    interwikiRoles: "ir",
    interwikiUsers: "iu"
};
const LONG_KEYS = Object.fromEntries(Object.entries(SHORT_KEYS).map(([long, short]) => [short, long]));

function checksum(body) {
    return crypto.createHash("sha256").update(body).digest("hex").slice(0, 8);
}

// empty arrays that are a real choice (e.g. no games selected) must survive.
const MEANINGFUL_EMPTY_ARRAYS = new Set([
    "speedrunGames", "speedrunPresets", "hiddenGroups", "interwikiRoles", "interwikiUsers", "talkWikis", "removedWikis"
]);

function compactConfig(config) {
    const out = {};
    for (const [key, short] of Object.entries(SHORT_KEYS)) {
        // older saves stored null for "everyone"; export it as an explicit list.
        let value = config?.[key];
        if (value === null && ["interwikiRoles", "interwikiUsers"].includes(key)) value = [];
        if (value === undefined || value === null || value === "") continue;
        if (Array.isArray(value) && value.length === 0 && !MEANINGFUL_EMPTY_ARRAYS.has(key)) continue;
        if (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0) continue;
        out[short] = value;
    }
    return out;
}

function expandConfig(compact) {
    const out = {};
    for (const [short, value] of Object.entries(compact || {})) {
        const key = LONG_KEYS[short];
        if (key) out[key] = value;
    }
    return out;
}

function exportConfig(config) {
    const payload = JSON.stringify({ v: CODE_VERSION, c: compactConfig(config) });
    const body = zlib.brotliCompressSync(Buffer.from(payload, "utf8"), {
        params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
            [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT
        }
    }).toString("base64url");
    return `${CODE_PREFIX}.${body}.${checksum(body)}`;
}

function decodePayload(body) {
    const raw = Buffer.from(body, "base64url");
    try {
        return JSON.parse(zlib.brotliDecompressSync(raw).toString("utf8"));
    } catch {
        // older codes used zlib deflate.
        try {
            return JSON.parse(zlib.inflateSync(raw).toString("utf8"));
        } catch {
            throw new Error("The configuration code could not be read.");
        }
    }
}

function parseCode(code) {
    const raw = String(code || "").trim();
    if (!raw) throw new Error("Paste a configuration code first.");
    if (raw.length > MAX_CODE_LENGTH) throw new Error("That configuration code is too long.");

    const parts = raw.split(".");
    if (parts.length !== 3 || parts[0] !== CODE_PREFIX) {
        throw new Error("That is not a valid configuration code.");
    }
    const [, body, sum] = parts;
    if (checksum(body) !== sum) {
        throw new Error("The configuration code is damaged or incomplete.");
    }

    const json = decodePayload(body);
    if (!json || typeof json !== "object" || Array.isArray(json)) {
        throw new Error("That configuration code uses an unsupported format.");
    }
    if (json.v !== undefined && ![1, 2].includes(json.v)) {
        throw new Error("That configuration code uses an unsupported format.");
    }

    // v2 uses short keys in `c`; v1 stored the full config in `config`.
    const config = json.c !== undefined ? expandConfig(json.c) : (json.config || json);
    if (!config || typeof config !== "object" || Array.isArray(config)) {
        throw new Error("That configuration code uses an unsupported format.");
    }
    return config;
}

const KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,30}$/;
const SETTING_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const ID_PATTERN = /^\d{17,20}$/;

function isUrl(value) {
    return typeof value === "string" && /^https?:\/\/\S+$/i.test(value);
}

function sanitizeBooleanMap(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const out = {};
    for (const [key, item] of Object.entries(value)) {
        if (typeof item === "boolean" && SETTING_PATTERN.test(key)) out[key] = item;
    }
    return out;
}

function sanitizeWiki(key, wiki) {
    if (!KEY_PATTERN.test(key) || !wiki || typeof wiki !== "object") return null;
    if (typeof wiki.name !== "string" || !wiki.name.trim()) return null;
    if (!isUrl(wiki.baseUrl) || !isUrl(wiki.apiEndpoint) || !isUrl(wiki.articlePath)) return null;
    return {
        name: wiki.name.trim().slice(0, 100),
        baseUrl: wiki.baseUrl.trim(),
        apiEndpoint: wiki.apiEndpoint.trim(),
        articlePath: wiki.articlePath.trim().endsWith("/") ? wiki.articlePath.trim() : `${wiki.articlePath.trim()}/`,
        prefix: typeof wiki.prefix === "string" && wiki.prefix.trim() ? wiki.prefix.trim().slice(0, 31) : key,
        ...(typeof wiki.emoji === "string" && /^\d{17,20}$/.test(wiki.emoji) ? { emoji: wiki.emoji } : {})
    };
}

// only known settings with valid types make it into the server config.
function sanitizeConfig(raw) {
    const out = {};

    if (typeof raw.name === "string") out.name = raw.name.slice(0, 100);
    if (typeof raw.bio === "string") out.bio = raw.bio.slice(0, 400);
    for (const key of ["pfp", "banner"]) {
        if (isUrl(raw[key])) out[key] = raw[key].trim();
    }
    if (typeof raw.defaultWiki === "string" && KEY_PATTERN.test(raw.defaultWiki)) {
        out.defaultWiki = raw.defaultWiki;
    }
    if (Array.isArray(raw.wikis)) {
        out.wikis = [...new Set(raw.wikis.filter(key => typeof key === "string" && KEY_PATTERN.test(key)))].slice(0, 50);
    }
    if (Array.isArray(raw.removedWikis)) {
        out.removedWikis = [...new Set(raw.removedWikis.filter(key => typeof key === "string" && KEY_PATTERN.test(key)))].slice(0, 50);
    }

    if (raw.wikiMap && typeof raw.wikiMap === "object" && !Array.isArray(raw.wikiMap)) {
        const wikiMap = {};
        for (const [id, key] of Object.entries(raw.wikiMap).slice(0, 100)) {
            if (/^\d{17,20}$/.test(id) && typeof key === "string" && KEY_PATTERN.test(key)) wikiMap[id] = key;
        }
        if (Object.keys(wikiMap).length > 0) out.wikiMap = wikiMap;
    }

    if (raw.customWikis && typeof raw.customWikis === "object" && !Array.isArray(raw.customWikis)) {
        const customWikis = {};
        for (const [key, wiki] of Object.entries(raw.customWikis).slice(0, 20)) {
            const clean = sanitizeWiki(key, wiki);
            if (clean) customWikis[key] = clean;
        }
        if (Object.keys(customWikis).length > 0) out.customWikis = customWikis;
    }

    for (const key of ["commands", "features"]) {
        const map = sanitizeBooleanMap(raw[key]);
        if (map && Object.keys(map).length > 0) out[key] = map;
    }
    if (Array.isArray(raw.speedrunGames)) {
        out.speedrunGames = [...new Set(raw.speedrunGames.filter(name => typeof name === "string" && SETTING_PATTERN.test(name)))].slice(0, 20);
    }

    for (const key of ["trackerRoleId", "deletionChannelId", "talkChannelId", "speedrunEmoji", "contribsEmoji"]) {
        // require a string: json numbers lose precision before this point.
        if (typeof raw[key] === "string" && ID_PATTERN.test(raw[key])) out[key] = raw[key];
    }

    if (typeof raw.cosmeticWiki === "string" && KEY_PATTERN.test(raw.cosmeticWiki)) {
        out.cosmeticWiki = raw.cosmeticWiki;
    }
    if (typeof raw.deletionWiki === "string" && KEY_PATTERN.test(raw.deletionWiki)) {
        out.deletionWiki = raw.deletionWiki;
    }

    const toNumber = (value, min, max) => {
        const number = Number(value);
        return Number.isFinite(number) && number >= min && number <= max ? number : null;
    };

    for (const key of ["deletionCheckIntervalMs", "talkCheckIntervalMs"]) {
        const value = toNumber(raw[key], 60000, 2 ** 31 - 1);
        if (value !== null) out[key] = value;
    }

    if (Array.isArray(raw.talkWikis)) {
        out.talkWikis = [...new Set(raw.talkWikis.filter(key => typeof key === "string" && KEY_PATTERN.test(key)))].slice(0, 25);
    }

    if (typeof raw.excludeImplicitGroups === "boolean") {
        out.excludeImplicitGroups = raw.excludeImplicitGroups;
    }
    if (Array.isArray(raw.hiddenGroups)) {
        out.hiddenGroups = [...new Set(raw.hiddenGroups.filter(group => typeof group === "string" && SETTING_PATTERN.test(group)))].slice(0, 50);
    }
    if (Array.isArray(raw.interwikiPermissions)) {
        out.interwikiPermissions = [...new Set(raw.interwikiPermissions.filter(id => typeof id === "string" && ID_PATTERN.test(id)))].slice(0, 25);
    }
    for (const key of ["interwikiRoles", "interwikiUsers"]) {
        const value = raw[key];
        if (value === undefined) continue;
        if (!Array.isArray(value)) throw new Error(`${key} must be a list of Discord IDs.`);
        // require strings: numbers lose precision before this point.
        const ids = [...new Set(value)];
        const invalid = ids.find(id => typeof id !== "string" || !ID_PATTERN.test(id));
        if (invalid !== undefined) throw new Error(`${key} contains an invalid ID: \`${String(invalid).slice(0, 40)}\`.`);
        // an explicitly empty list is a valid policy.
        out[key] = ids.slice(0, 25);
    }

    const sanitizeDistribution = value => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return null;
        const distribution = {};
        for (const [channelId, universes] of Object.entries(value).slice(0, 50)) {
            if (!ID_PATTERN.test(channelId)) continue;
            const entries = (Array.isArray(universes) ? universes : [universes])
                .map(entry => {
                    if (entry && typeof entry === "object") {
                        const universeId = String(entry.universeId || entry.id || "");
                        if (!/^\d+$/.test(universeId)) return null;
                        return {
                            universeId,
                            ...(entry.ping === false ? { ping: false } : {}),
                            ...(entry.updateSet === false ? { updateSet: false } : {}),
                            ...(entry.updateSet === true ? { updateSet: true } : {}),
                            ...(entry.visitSet === false ? { visitSet: false } : {}),
                            ...(entry.visitSet === true ? { visitSet: true } : {}),
                            ...(entry.updatePing === false ? { updatePing: false } : {}),
                            ...(entry.updatePing === true ? { updatePing: true } : {}),
                            ...(entry.visitPing === false ? { visitPing: false } : {}),
                            ...(entry.visitPing === true ? { visitPing: true } : {}),
                            ...(Number(entry.frequency) > 0 ? { frequency: Number(entry.frequency) } : {})
                        };
                    }
                    return /^\d+$/.test(String(entry)) ? String(entry) : null;
                })
                .filter(Boolean);
            if (entries.length > 0) distribution[channelId] = entries;
        }
        return Object.keys(distribution).length > 0 ? distribution : null;
    };

    if (raw.upload && typeof raw.upload === "object" && !Array.isArray(raw.upload)) {
        const upload = {};
        for (const key of ["pendingTtlMs", "maxFileBytes", "maxTotalBytes", "sessionTtlMs"]) {
            const value = toNumber(raw.upload[key], 1000, 7 * 24 * 60 * 60 * 1000);
            if (value !== null) upload[key] = value;
        }
        if (Object.keys(upload).length > 0) out.upload = upload;
    }

    if (raw.tracker && typeof raw.tracker === "object" && !Array.isArray(raw.tracker)) {
        const tracker = {};
        for (const key of ["frequency", "updateBatchWindowMs", "updatePingAfterMs", "intervalMs"]) {
            const value = toNumber(raw.tracker[key], key === "updatePingAfterMs" ? 0 : 60000, 30 * 24 * 60 * 60 * 1000);
            if (value !== null) tracker[key] = value;
        }
        const distribution = sanitizeDistribution(raw.tracker.distribution);
        if (distribution) tracker.distribution = distribution;
        if (Object.keys(tracker).length > 0) out.tracker = tracker;
    }

    if (raw.eventTracker && typeof raw.eventTracker === "object" && !Array.isArray(raw.eventTracker)) {
        const event = {};
        if (["public", "private"].includes(raw.eventTracker.visibility)) event.visibility = raw.eventTracker.visibility;
        for (const key of ["lookaheadDays", "pastEventGraceDays", "maxPages", "fetchRetryAttempts", "requestStaggerMs"]) {
            const value = toNumber(raw.eventTracker[key], 0, 3650);
            if (value !== null) event[key] = value;
        }
        const interval = toNumber(raw.eventTracker.intervalMs, 60000, 24 * 60 * 60 * 1000);
        if (interval !== null) event.intervalMs = interval;
        if (typeof raw.eventTracker.createDiscordEvents === "boolean") {
            event.createDiscordEvents = raw.eventTracker.createDiscordEvents;
        }
        if (ID_PATTERN.test(String(raw.eventTracker.roleId || ""))) event.roleId = String(raw.eventTracker.roleId);
        const distribution = sanitizeDistribution(raw.eventTracker.distribution);
        if (distribution) event.distribution = distribution;
        if (Object.keys(event).length > 0) out.eventTracker = event;
    }

    return out;
}

function importConfig(code) {
    const config = sanitizeConfig(parseCode(code));
    if (Object.keys(config).length === 0) {
        throw new Error("That configuration code contains no usable settings.");
    }
    return config;
}

module.exports = { exportConfig, importConfig, parseCode, sanitizeConfig };
