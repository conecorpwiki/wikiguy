const fs = require("fs");
const path = require("path");
const {
    editMe,
    COMMANDS,
    FEATURES,
    WIKIS,
    WIKI_MAP,
    ADMIN_USER_IDS,
    UPLOAD,
    COSMETIC,
    TRACKER,
    EVENT_TRACKER,
    CONFIG_BACKUP,
    DELETION_CHANNEL_ID,
    DELETION_CHECK_INTERVAL_MS,
    DELETION_WIKI,
    TALK_CHANNEL_ID,
    TALK_CHECK_INTERVAL_MS,
    TALK_WIKI,
    EMOJIS
} = require("../config.js");

const DATA_DIR = path.join(__dirname, "..", "data");
const STATE_PATH = path.join(DATA_DIR, "server-config.json");
const BACKUP_DIR = path.join(__dirname, "..", "backups");
const BACKUP_PATTERN = /^server-config-.*\.json$/;

// slash commands that only exist in one server, no matter what a server saves.
const GUILD_LOCKED_COMMANDS = {
    upload: UPLOAD?.guildId,
    cosmetic: COSMETIC?.guildId
};

// background features that only run in one server.
const GUILD_LOCKED_FEATURES = {
    // discord scheduled events are derik's feature: only that server.
    discordEvents: TRACKER?.guildId,
    // fih's watchers and uploads: only the doors wiki server.
    deletionWatch: UPLOAD?.guildId,
    talkWatch: UPLOAD?.guildId,
    uploads: UPLOAD?.guildId
};

// speedrun games (sb64, sr, abj, utg, ufg) are available in every server;
// each server picks them in the speedrun configuration modal.

let saved = {};

// another instance (or an external edit) may change the data file. re-read it
// when its modification time changed instead of serving a stale memory copy.
let lastMtime = null;
let lastMtimeCheck = 0;

function reloadIfChanged() {
    const now = Date.now();
    if (now - lastMtimeCheck < 1000) return;
    lastMtimeCheck = now;
    try {
        const mtime = fs.statSync(STATE_PATH).mtimeMs;
        if (mtime === lastMtime) return;
        const parsed = readJson(STATE_PATH);
        saved = parsed && typeof parsed === "object" ? parsed : {};
        lastMtime = mtime;
    } catch (error) {
        if (error.code !== "ENOENT") {
            console.warn("Could not reload data/server-config.json:", error.message);
        }
    }
}

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, "utf8"));
}

// always start a write from the latest file so another server's entry is never
// overwritten with a stale in-memory copy.
function readSavedFromDisk() {
    try {
        if (!fs.existsSync(STATE_PATH)) {
            // never let a missing file turn a write into an empty configuration.
            return Object.keys(saved).length > 0 ? structuredClone(saved) : {};
        }
        const parsed = readJson(STATE_PATH);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (error) {
        console.warn("Could not read data/server-config.json, using memory:", error.message);
        // deep clone so a failed mutation can't alter the saved snapshot.
        return structuredClone(saved);
    }
}

// writes to a temp file first and renames it into place, so a crash or a full
// disk can never leave a half-written data file.
function persist(data) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tempPath = `${STATE_PATH}.tmp`;
    try {
        fs.writeFileSync(tempPath, `${JSON.stringify(data, null, 2)}\n`);
        fs.renameSync(tempPath, STATE_PATH);
    } catch (error) {
        try {
            fs.rmSync(tempPath, { force: true });
        } catch {}
        throw error;
    }
}

function ensureBackupDir() {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

function listBackups() {
    try {
        if (!fs.existsSync(BACKUP_DIR)) return [];
        return fs.readdirSync(BACKUP_DIR).filter(name => BACKUP_PATTERN.test(name)).sort();
    } catch {
        return [];
    }
}

function pruneBackups() {
    const retention = Number(CONFIG_BACKUP?.retention) > 0 ? Number(CONFIG_BACKUP.retention) : 30;
    const files = listBackups();
    while (files.length > retention) {
        const oldest = files.shift();
        try {
            fs.rmSync(path.join(BACKUP_DIR, oldest), { force: true });
        } catch (error) {
            console.warn(`Could not remove old backup ${oldest}:`, error.message);
        }
    }
}

function createBackup(reason = "scheduled") {
    try {
        if (!fs.existsSync(STATE_PATH)) return null;
        ensureBackupDir();
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const target = path.join(BACKUP_DIR, `server-config-${stamp}.json`);
        fs.copyFileSync(STATE_PATH, target);
        pruneBackups();
        return target;
    } catch (error) {
        console.error(`Could not create a server config backup (${reason}):`, error.message);
        return null;
    }
}

function startConfigBackups(intervalMs) {
    ensureBackupDir();
    createBackup("startup");
    const configured = Number(CONFIG_BACKUP?.intervalMs);
    const ms = Number(intervalMs) > 0
        ? Number(intervalMs)
        : Number.isFinite(configured) && configured > 0 ? configured : 12 * 60 * 60 * 1000;
    const timer = setInterval(() => createBackup("scheduled"), ms);
    timer.unref?.();
    console.log(`serverConfig: backing up to backups/ every ${Math.round(ms / 60000)} minutes.`);
    return timer;
}

// after /admin edits, wait until the server stops changing things, then back
// up once. every new edit restarts the wait.
let backupTimer = null;

function scheduleConfigBackup() {
    if (backupTimer) clearTimeout(backupTimer);
    const configured = Number(CONFIG_BACKUP?.debounceMs);
    const delay = Number.isFinite(configured) && configured > 0 ? configured : 2 * 60 * 1000;
    backupTimer = setTimeout(() => {
        backupTimer = null;
        createBackup("after /admin changes");
    }, delay);
    backupTimer.unref?.();
}

// reads data/server-config.json. if it's missing or corrupt, the newest
// readable backup is restored instead, so /admin settings survive data loss.
function load() {
    if (fs.existsSync(STATE_PATH)) {
        try {
            const parsed = readJson(STATE_PATH);
            saved = parsed && typeof parsed === "object" ? parsed : {};
            return;
        } catch (error) {
            console.warn("Could not read data/server-config.json:", error.message);
        }
    }

    const backups = listBackups();
    while (backups.length > 0) {
        const name = backups.pop();
        try {
            const parsed = readJson(path.join(BACKUP_DIR, name));
            saved = parsed && typeof parsed === "object" ? parsed : {};
            try {
                persist(saved);
            } catch (error) {
                console.warn("Could not write the restored settings to data/server-config.json:", error.message);
            }
            console.warn(`serverConfig: restored settings from backup ${name}.`);
            return;
        } catch (error) {
            console.warn(`Could not read backup ${name}:`, error.message);
        }
    }

    saved = {};
}

function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function deepMerge(base, override) {
    if (!isPlainObject(base) || !isPlainObject(override)) {
        return override === undefined ? base : override;
    }
    const result = { ...base };
    for (const [key, value] of Object.entries(override)) {
        // distribution maps are complete snapshots: replace them so channels
        // removed in /admin actually disappear.
        if (key === "distribution") {
            result[key] = value;
            continue;
        }
        result[key] = isPlainObject(value) && isPlainObject(base[key])
            ? deepMerge(base[key], value)
            : value;
    }
    return result;
}

// config.js defaults -> editMe.default -> editMe[guildId] -> saved /admin values
function getServerConfig(guildId) {
    reloadIfChanged();
    const id = guildId ? String(guildId) : null;
    let config = editMe?.default || {};
    if (id && editMe?.[id]) config = deepMerge(config, editMe[id]);
    if (id && saved[id]) config = deepMerge(config, saved[id]);
    return config;
}

function getSavedConfig(guildId) {
    reloadIfChanged();
    const id = guildId ? String(guildId) : null;
    return id && saved[id] ? saved[id] : {};
}

// every server that has saved settings or editMe defaults.
function getConfiguredGuildIds() {
    return [...new Set([
        ...Object.keys(saved),
        ...Object.keys(editMe || {}).filter(id => id !== "default")
    ])];
}

// a server counts as set up once it has saved settings (or has editMe defaults).
function isServerConfigured(guildId) {
    if (!guildId) return true;
    const id = String(guildId);
    return Boolean(saved[id] || editMe?.[id]);
}

function setServerOverrides(guildId, patch) {
    if (!guildId) return false;
    const id = String(guildId);
    try {
        const current = readSavedFromDisk();
        current[id] = deepMerge(current[id] || {}, patch);
        persist(current);
        saved = current;
        scheduleConfigBackup();
        return true;
    } catch (error) {
        console.error("Could not save server config:", error.message);
        return false;
    }
}

function resetServerOverrides(guildId) {
    if (!guildId) return false;
    const id = String(guildId);
    try {
        const current = readSavedFromDisk();
        delete current[id];
        persist(current);
        saved = current;
        // a stale archive would revive the settings on the next restart.
        let durable = true;
        try {
            const archiveDir = path.join(DATA_DIR, "archive");
            if (fs.existsSync(archiveDir)) {
                for (const name of fs.readdirSync(archiveDir)) {
                    if (name.startsWith(`${id}-`) && name.endsWith(".json")) {
                        fs.rmSync(path.join(archiveDir, name), { force: true });
                    }
                }
            }
        } catch (error) {
            console.warn("Could not remove archived settings:", error.message);
            durable = false;
        }
        // back up immediately so a pre-reset backup is never the newest one.
        if (!createBackup("after reset")) durable = false;
        if (!durable) {
            console.error("Reset was saved but is not durable: archive cleanup or backup failed.");
        }
        return durable;
    } catch (error) {
        console.error("Could not save server config:", error.message);
        return false;
    }
}

// when the bot is removed from a server its saved settings are moved to
// data/archive/ instead of just being lost, and restored if it's added back.
function archiveServerConfig(guildId) {
    const id = String(guildId);
    const current = readSavedFromDisk();
    if (!current[id]) return false;
    const archiveDir = path.join(DATA_DIR, "archive");
    const archivePath = path.join(archiveDir, `${id}-${Date.now()}.json`);
    try {
        fs.mkdirSync(archiveDir, { recursive: true });
        fs.writeFileSync(archivePath, `${JSON.stringify(current[id], null, 2)}\n`);
        delete current[id];
        persist(current);
        saved = current;
        return true;
    } catch (error) {
        console.error("Could not archive server config:", error.message);
        return false;
    }
}

function restoreServerConfig(guildId) {
    const id = String(guildId);
    const current = readSavedFromDisk();
    if (current[id]) return false;
    const archiveDir = path.join(DATA_DIR, "archive");
    try {
        if (!fs.existsSync(archiveDir)) return false;
        const files = fs.readdirSync(archiveDir)
            .filter(name => name.startsWith(`${id}-`) && name.endsWith(".json"))
            .sort();
        if (files.length === 0) return false;
        const latest = files[files.length - 1];
        const parsed = JSON.parse(fs.readFileSync(path.join(archiveDir, latest), "utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
        current[id] = parsed;
        persist(current);
        saved = current;
        // the settings are active now; a failed cleanup must not report failure.
        try {
            fs.rmSync(path.join(archiveDir, latest), { force: true });
        } catch (error) {
            console.warn(`Restored settings but could not remove archive ${latest}:`, error.message);
        }
        return true;
    } catch (error) {
        console.warn("Could not restore server config:", error.message);
        return false;
    }
}

function getServerCommandEnabled(guildId, commandName) {
    if (commandName === "panel" || commandName === "setup") return true;
    const lockedGuild = GUILD_LOCKED_COMMANDS[commandName];
    if (lockedGuild && String(guildId) !== String(lockedGuild)) return false;
    const config = getServerConfig(guildId);
    const value = config.commands?.[commandName];
    // a per-server choice wins over the global default in config.js.
    if (typeof value === "boolean") return value;
    return COMMANDS[commandName] !== false;
}

function isCommandInAnyServer(commandName) {
    return !GUILD_LOCKED_COMMANDS[commandName];
}

// whether a command/feature/preset can run in this server at all (ignoring
// whether it's currently toggled on). used to hide irrelevant options.
function isCommandAvailableInServer(guildId, commandName) {
    const lockedGuild = GUILD_LOCKED_COMMANDS[commandName];
    return !lockedGuild || String(guildId) === String(lockedGuild);
}

function isFeatureAvailableInServer(guildId, featureName) {
    const lockedGuild = GUILD_LOCKED_FEATURES[featureName];
    return !lockedGuild || String(guildId) === String(lockedGuild);
}

function getServerFeature(guildId, featureName) {
    const lockedGuild = GUILD_LOCKED_FEATURES[featureName];
    if (lockedGuild && String(guildId) !== String(lockedGuild)) return false;
    const config = getServerConfig(guildId);
    const value = config.features?.[featureName];
    if (typeof value === "boolean") return value;
    return FEATURES[featureName] === true;
}

function isSpeedrunGameEnabled(guildId, subcommand) {
    const config = getServerConfig(guildId);

    if (!guildId) {
        // dms can't be configured: keep the default games available.
        const games = Array.isArray(config.speedrunGames) ? config.speedrunGames : ["sb64", "sr", "abj"];
        return games.includes(subcommand);
    }

    // nothing is on until a server checks games in the speedrun modal.
    return Array.isArray(config.speedrunGames) && config.speedrunGames.includes(subcommand);
}

function getEnabledWikiKeys(guildId) {
    const config = getServerConfig(guildId);
    const catalogue = getServerWikis(guildId);
    if (Array.isArray(config.wikis) && config.wikis.length > 0) {
        const enabled = config.wikis.filter(key => catalogue[key]);
        // if the saved list references wikis that no longer exist, fall back to
        // everything instead of leaving the server with no usable wiki.
        if (enabled.length > 0) return enabled;
    }
    return Object.keys(catalogue);
}

// the global presets plus the ones added with /admin in this server.
function getCustomWikis(guildId) {
    const config = getServerConfig(guildId);
    const custom = config.customWikis;
    return custom && typeof custom === "object" && !Array.isArray(custom) ? custom : {};
}

function getServerWikis(guildId) {
    const removed = new Set(getRemovedWikiKeys(guildId));
    const all = { ...WIKIS, ...getCustomWikis(guildId) };
    if (removed.size === 0) return all;
    return Object.fromEntries(Object.entries(all).filter(([key]) => !removed.has(key)));
}

// built-in presets a server removed with /admin (reversible with Reset).
function getRemovedWikiKeys(guildId) {
    const list = getServerConfig(guildId).removedWikis;
    return Array.isArray(list) ? list.filter(key => typeof key === "string") : [];
}

function setRemovedWikiKeys(guildId, keys) {
    const id = String(guildId);
    const next = readSavedFromDisk();
    next[id] = next[id] || {};
    if (keys.length > 0) next[id].removedWikis = keys;
    else delete next[id].removedWikis;
    try {
        persist(next);
        saved = next;
        scheduleConfigBackup();
        return true;
    } catch (error) {
        console.error("Could not save server config:", error.message);
        return false;
    }
}

// removes a custom wiki, or marks a built-in preset as removed for this server.
// accepts the internal key or the wiki prefix.
function removeWiki(guildId, key) {
    if (!guildId || !key) return false;
    const id = String(guildId);
    const resolved = resolveWikiKey(id, key) || key;
    if (saved[id]?.customWikis?.[resolved]) {
        return removeCustomWiki(id, resolved);
    }
    if (WIKIS[resolved]) {
        const removed = getRemovedWikiKeys(id);
        if (removed.includes(resolved)) return false;
        return setRemovedWikiKeys(id, [...removed, resolved]);
    }
    return false;
}

// a server that saved its own channel -> wiki map replaces the global one.
function getServerWikiMap(guildId) {
    const config = getServerConfig(guildId);
    const savedMap = config.wikiMap;
    if (savedMap && typeof savedMap === "object" && !Array.isArray(savedMap)) return savedMap;
    return WIKI_MAP || {};
}

function resolveWikiKey(guildId, value) {
    if (!value) return null;
    const catalogue = getServerWikis(guildId);
    const input = String(value).trim();
    if (catalogue[input]) return input;

    // wiki names are the user-facing identifier, matched case-insensitively.
    const lower = input.toLowerCase();
    const byName = Object.keys(catalogue).filter(key => String(catalogue[key].name || "").toLowerCase() === lower);
    if (byName.length === 1) return byName[0];
    if (byName.length > 1) {
        // two wikis share a name apart from capitalisation: require exact case.
        const exact = byName.filter(key => catalogue[key].name === input);
        return exact.length === 1 ? exact[0] : null;
    }

    // prefixes still resolve for older configurations.
    return Object.keys(catalogue)
        .find(key => String(catalogue[key].prefix || "").toLowerCase() === lower) || null;
}

function getServerWiki(guildId, wikiKey) {
    if (!wikiKey) return null;
    const catalogue = getServerWikis(guildId);
    return catalogue[wikiKey] || catalogue[resolveWikiKey(guildId, wikiKey)] || null;
}

function setCustomWiki(guildId, key, wiki) {
    if (!guildId) return false;
    const id = String(guildId);
    const merged = getServerConfig(id);
    const catalogue = getServerWikis(id);
    const patch = {
        customWikis: { ...(merged.customWikis || {}), [key]: wiki }
    };
    if (Array.isArray(merged.wikis)) {
        // keep only wikis that still exist, then make sure the new one is on.
        patch.wikis = [...new Set([
            ...merged.wikis.filter(item => catalogue[item] || item === key),
            key
        ])];
    }
    return setServerOverrides(id, patch);
}

// replaces (or clears) the server's channel -> wiki map.
function setWikiMap(guildId, map) {
    if (!guildId) return false;
    const id = String(guildId);
    const next = readSavedFromDisk();
    next[id] = next[id] || {};
    if (Object.keys(map).length > 0) next[id].wikiMap = map;
    else delete next[id].wikiMap;
    try {
        persist(next);
        saved = next;
        scheduleConfigBackup();
        return true;
    } catch (error) {
        console.error("Could not save server config:", error.message);
        return false;
    }
}

function removeCustomWiki(guildId, key) {
    if (!guildId) return false;
    const id = String(guildId);
    const next = readSavedFromDisk();
    if (!next[id]?.customWikis?.[key]) return false;
    delete next[id].customWikis[key];
    if (Array.isArray(next[id].wikis)) next[id].wikis = next[id].wikis.filter(item => item !== key);
    if (next[id].defaultWiki === key) delete next[id].defaultWiki;
    try {
        persist(next);
        saved = next;
        scheduleConfigBackup();
        return true;
    } catch (error) {
        console.error("Could not save server config:", error.message);
        return false;
    }
}

// /user and [[User:X]] display options.
function getUserLookupConfig(guildId) {
    const config = getServerConfig(guildId);
    return {
        excludeImplicitGroups: config.excludeImplicitGroups !== false,
        hiddenGroups: Array.isArray(config.hiddenGroups)
            ? config.hiddenGroups.filter(group => typeof group === "string")
            : []
    };
}

// who may use interwiki links. empty role/user lists = everyone.
function getInterwikiRoles(guildId) {
    const list = getServerConfig(guildId).interwikiRoles;
    return Array.isArray(list) ? list.filter(id => typeof id === "string") : [];
}

function getInterwikiUsers(guildId) {
    const list = getServerConfig(guildId).interwikiUsers;
    return Array.isArray(list) ? list.filter(id => typeof id === "string") : [];
}

function getWatcherChannel(guildId, kind) {
    const config = getServerConfig(guildId);
    const key = kind === "talk" ? "talkChannelId" : "deletionChannelId";
    return config[key] || (kind === "talk" ? TALK_CHANNEL_ID : DELETION_CHANNEL_ID) || null;
}

// these features run in one server each, so their saved settings are read from
// that server (config.js values are the defaults).
function getUploadConfig() {
    return { ...UPLOAD, ...(getServerConfig(UPLOAD?.guildId).upload || {}) };
}

function getTrackerConfig(guildId) {
    const id = guildId || TRACKER?.guildId;
    return { ...TRACKER, ...(getServerConfig(id).tracker || {}) };
}

// visit pings can use their own role; it falls back to the update role.
function getVisitPingRoleId(guildId) {
    const config = getServerConfig(guildId);
    return config.visitPingRoleId || getTrackerRoleId(guildId);
}

// every configured route with the server that supplied it (null = operator
// route from config.js). used to enforce route ownership at delivery.
function getTrackerRoutes() {
    const routes = new Map();
    for (const [channelId, universes] of Object.entries(TRACKER?.distribution || {})) {
        routes.set(channelId, { universes, ownerGuildId: null });
    }
    const ids = new Set([
        ...Object.keys(saved),
        ...Object.keys(editMe || {}).filter(id => id !== "default")
    ]);
    for (const id of ids) {
        const distribution = getServerConfig(id).tracker?.distribution;
        if (!distribution || typeof distribution !== "object" || Array.isArray(distribution)) continue;
        for (const [channelId, universes] of Object.entries(distribution)) {
            routes.set(channelId, { universes, ownerGuildId: String(id) });
        }
    }
    return routes;
}

// every server's saved distribution is merged over the global one, so a
// tracker configured in one server still tracks its channels.
function getTrackerDistributions() {
    const merged = {
        ...(TRACKER?.distribution || {}),
        ...(editMe?.default?.tracker?.distribution || {})
    };
    const ids = new Set([
        ...Object.keys(saved),
        ...Object.keys(editMe || {}).filter(id => id !== "default")
    ]);
    for (const id of ids) {
        const distribution = getServerConfig(id).tracker?.distribution;
        if (distribution && typeof distribution === "object" && !Array.isArray(distribution)) {
            Object.assign(merged, distribution);
        }
    }
    return merged;
}
function getEventTrackerConfig(guildId) {
    // shared scheduler/query policy is operator-owned: without a guild only the
    // deployment defaults apply, never another guild's saved overrides.
    if (!guildId) return { ...EVENT_TRACKER };
    return { ...EVENT_TRACKER, ...(getServerConfig(guildId).eventTracker || {}) };
}

function getWatcherInterval(guildId, kind) {
    const config = getServerConfig(guildId);
    const key = kind === "talk" ? "talkCheckIntervalMs" : "deletionCheckIntervalMs";
    return config[key] || (kind === "talk" ? TALK_CHECK_INTERVAL_MS : DELETION_CHECK_INTERVAL_MS);
}

// wiki the deletion watcher reads (config.js default, overridable per server).
function getDeletionWiki(guildId) {
    const config = getServerConfig(guildId);
    return config.deletionWiki || DELETION_WIKI;
}

// wikis the talk page watcher monitors. empty selection falls back to the
// server's default wiki.
function getTalkWikis(guildId) {    const config = getServerConfig(guildId);
    const catalogue = getServerWikis(guildId);
    const selected = Array.isArray(config.talkWikis)
        ? config.talkWikis.filter(key => catalogue[key])
        : [];
    if (selected.length > 0) return selected;
    const fallback = getDefaultWikiKey(guildId)
        || (catalogue[TALK_WIKI] ? TALK_WIKI : null)
        || Object.keys(catalogue)[0];
    return fallback ? [fallback] : [];
}

function isWikiEnabled(guildId, wikiKey) {
    if (!wikiKey) return true;
    return getEnabledWikiKeys(guildId).includes(wikiKey);
}

function getDefaultWikiKey(guildId) {
    const config = getServerConfig(guildId);
    const catalogue = getServerWikis(guildId);

    // an explicit default only counts when that wiki is enabled here.
    if (config.defaultWiki && catalogue[config.defaultWiki] && isWikiEnabled(guildId, config.defaultWiki)) {
        return config.defaultWiki;
    }

    // otherwise use the default of the enabled set, or the first enabled wiki.
    const enabled = getEnabledWikiKeys(guildId);
    return enabled.find(key => catalogue[key]?.default) || enabled[0] || null;
}

function getServerProfile(guildId) {
    const config = getServerConfig(guildId);
    return {
        name: typeof config.name === "string" ? config.name : "",
        pfp: typeof config.pfp === "string" ? config.pfp : "",
        bio: typeof config.bio === "string" ? config.bio : "",
        banner: typeof config.banner === "string" ? config.banner : ""
    };
}

function getTrackerRoleId(guildId) {
    const config = getServerConfig(guildId);
    return config.trackerRoleId || TRACKER?.roleId || null;
}

// custom emoji shown on /speedrun buttons (falls back to config.js).
function getSpeedrunEmoji(guildId) {
    const config = getServerConfig(guildId);
    return config.speedrunEmoji || EMOJIS?.speedrun || null;
}

// custom emoji shown in contribution score lists (falls back to config.js).
function getContribsEmoji(guildId) {
    const config = getServerConfig(guildId);
    return config.contribsEmoji || EMOJIS?.contribs || null;
}

function isAdminUser(userId) {
    return ADMIN_USER_IDS.map(String).includes(String(userId));
}

// applies the saved profile to the bot's per-server profile. with changedKeys,
// only those fields are sent (so clearing a field removes it); without it,
// only non-empty fields are applied (so a restart doesn't wipe anything).
async function applyServerProfile(guild, changedKeys = null) {
    if (!guild?.members?.editMe) return;
    const profile = getServerProfile(guild.id);
    const options = {};

    const set = (key, option, value, maxLength) => {
        if (changedKeys) {
            if (!changedKeys.includes(key)) return;
            options[option] = value ? String(value).slice(0, maxLength) : null;
        } else if (value) {
            options[option] = String(value).slice(0, maxLength);
        }
    };

    set("name", "nick", profile.name, 32);
    set("bio", "bio", profile.bio, 190);
    set("pfp", "avatar", profile.pfp, 2000);
    set("banner", "banner", profile.banner, 2000);

    // a guild avatar/banner URL contains its server id: never apply one that
    // belongs to a different server.
    const fromOtherGuild = url => {
        const match = String(url || "").match(/\/guilds\/(\d+)\//);
        return Boolean(match && match[1] !== String(guild.id));
    };
    for (const option of ["avatar", "banner"]) {
        if (options[option] && fromOtherGuild(options[option])) {
            console.warn(`Refusing to apply the ${option} from another server to ${guild.id}.`);
            delete options[option];
        }
    }

    if (Object.keys(options).length === 0) return;
    await guild.members.editMe({
        ...options,
        reason: "Per-server profile configured with /admin"
    });
}

// old tracker entries used update/visit/ping; normalize them to the split flags.
function migrateDistribution(distribution) {
    if (!distribution || typeof distribution !== "object" || Array.isArray(distribution)) return false;
    let changed = false;

    for (const [channelId, universes] of Object.entries(distribution)) {
        const list = Array.isArray(universes) ? universes : [universes];
        const migrated = list.map(entry => {
            if (!entry || typeof entry !== "object") return entry;
            if (entry.update === undefined && entry.visit === undefined && entry.ping === undefined) return entry;

            const next = { ...entry };
            let entryChanged = false;
            if (next.update !== undefined) {
                if (next.updateSet === undefined) next.updateSet = next.update;
                delete next.update;
                entryChanged = true;
            }
            if (next.visit !== undefined) {
                if (next.visitSet === undefined) next.visitSet = next.visit;
                delete next.visit;
                entryChanged = true;
            }
            if (next.ping !== undefined) {
                if (next.updatePing === undefined) {
                    next.updatePing = next.ping;
                    entryChanged = true;
                }
                if (next.visitPing === undefined && next.ping === true) {
                    next.visitPing = true;
                    entryChanged = true;
                }
                // `ping` is kept: the event tracker still reads it for shared
                // routes, and ping:false must keep suppressing its mentions.
            }
            if (entryChanged) changed = true;
            return next;
        });
        distribution[channelId] = Array.isArray(universes) ? migrated : migrated[0];
    }

    return changed;
}

// old configurations referenced wikis by key. keys still resolve, but drop
// references to wikis that no longer exist so the name-based editor stays clean.
function migrateSavedConfig(config) {
    let changed = false;
    for (const [id, entry] of Object.entries(config)) {
        if (!entry || typeof entry !== "object") continue;
        const custom = entry.customWikis && typeof entry.customWikis === "object" ? entry.customWikis : {};
        // effective catalogue for this server, including inherited entries.
        const catalogue = {
            ...WIKIS,
            ...(editMe?.default?.customWikis || {}),
            ...(editMe?.[id]?.customWikis || {}),
            ...custom
        };
        // arrays replace instead of merging (same rule as getServerConfig).
        const removedList = Array.isArray(entry.removedWikis)
            ? entry.removedWikis
            : Array.isArray(editMe?.[id]?.removedWikis)
                ? editMe[id].removedWikis
                : (editMe?.default?.removedWikis || []);
        for (const key of removedList) {
            delete catalogue[key];
        }

        if (Array.isArray(entry.wikis)) {
            const filtered = [...new Set(entry.wikis.filter(key => catalogue[key]))];
            if (filtered.length !== entry.wikis.length) {
                entry.wikis = filtered;
                changed = true;
            }
        }
        if (Array.isArray(entry.talkWikis)) {
            const filtered = entry.talkWikis.filter(key => catalogue[key]);
            if (filtered.length !== entry.talkWikis.length) {
                entry.talkWikis = filtered;
                changed = true;
            }
        }
        if (entry.defaultWiki && !catalogue[entry.defaultWiki]) {
            delete entry.defaultWiki;
            changed = true;
        }
        if (entry.wikiMap && typeof entry.wikiMap === "object" && !Array.isArray(entry.wikiMap)) {
            for (const [channelId, key] of Object.entries(entry.wikiMap)) {
                if (!catalogue[key]) {
                    delete entry.wikiMap[channelId];
                    changed = true;
                }
            }
        }
        if (migrateDistribution(entry.tracker?.distribution)) changed = true;
    }
    return changed;
}

// load saved settings (or the newest backup) once when the module is first used.
load();

// migrate old key-based references once, then keep the cleaned file.
if (migrateSavedConfig(saved)) {
    try {
        persist(saved);
        console.log("serverConfig: migrated old wiki references.");
    } catch (error) {
        console.warn("Could not write the migrated server config:", error.message);
    }
}

// fills in profile values that discord already has but the data file lost
// (for example after a redeploy), so the panel knows about them again.
function captureServerProfile(guild) {
    const member = guild?.members?.me;
    if (!member) return false;

    const profile = getServerProfile(guild.id);
    const patch = {};
    if (!profile.name && member.nickname) patch.name = member.nickname;
    if (!profile.pfp && typeof member.avatarURL === "function") {
        const avatar = member.avatarURL({ size: 256 });
        if (avatar) patch.pfp = avatar;
    }
    if (!profile.banner && typeof member.bannerURL === "function") {
        const banner = member.bannerURL({ size: 1024 });
        if (banner) patch.banner = banner;
    }
    if (Object.keys(patch).length === 0) return false;
    return setServerOverrides(guild.id, patch);
}

module.exports = {
    getServerConfig,
    getSavedConfig,
    getConfiguredGuildIds,
    isServerConfigured,
    setServerOverrides,
    resetServerOverrides,
    archiveServerConfig,
    restoreServerConfig,
    createBackup,
    startConfigBackups,
    getServerCommandEnabled,
    isCommandInAnyServer,
    isCommandAvailableInServer,
    isFeatureAvailableInServer,
    getServerFeature,
    isSpeedrunGameEnabled,
    getEnabledWikiKeys,
    getServerWikis,
    getServerWiki,
    resolveWikiKey,
    getServerWikiMap,
    getCustomWikis,
    getRemovedWikiKeys,
    removeWiki,
    setCustomWiki,
    removeCustomWiki,
    setWikiMap,
    getWatcherChannel,
    getUserLookupConfig,
    getInterwikiRoles,
    getInterwikiUsers,
    getUploadConfig,
    getTrackerConfig,
    getTrackerDistributions,
    getTrackerRoutes,
    getVisitPingRoleId,
    getEventTrackerConfig,
    getWatcherInterval,
    getTalkWikis,
    getDeletionWiki,
    isWikiEnabled,
    getDefaultWikiKey,
    getServerProfile,
    getTrackerRoleId,
    getSpeedrunEmoji,
    getContribsEmoji,
    isAdminUser,
    applyServerProfile,
    captureServerProfile
};
