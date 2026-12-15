const fs = require("fs");
const path = require("path");
const {
    editMe,
    COMMANDS,
    FEATURES,
    WIKIS,
    ADMIN_USER_IDS,
    UPLOAD,
    COSMETIC,
    TRACKER
} = require("../config.js");

const DATA_DIR = path.join(__dirname, "..", "data");
const STATE_PATH = path.join(DATA_DIR, "server-config.json");

// Slash commands that only exist in one server, no matter what a server saves.
const GUILD_LOCKED_COMMANDS = {
    upload: UPLOAD?.guildId,
    cosmetic: COSMETIC?.guildId
};

// Background features that only run in one server.
const GUILD_LOCKED_FEATURES = {
    // Discord scheduled events are Derik's feature: only that server.
    discordEvents: TRACKER?.guildId,
    // fih's watchers and uploads: only the DOORS Wiki server.
    deletionWatch: UPLOAD?.guildId,
    talkWatch: UPLOAD?.guildId,
    uploads: UPLOAD?.guildId
};

// Speedrun presets that only work in one server (Derik's).
const GUILD_LOCKED_SPEEDRUN_PRESETS = {
    "untitled-tag-game": COSMETIC?.guildId
};

let saved = {};

function load() {
    try {
        if (!fs.existsSync(STATE_PATH)) return;
        const parsed = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
        saved = parsed && typeof parsed === "object" ? parsed : {};
    } catch (error) {
        console.warn("Could not read data/server-config.json, starting fresh:", error.message);
        saved = {};
    }
}

function save() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATE_PATH, `${JSON.stringify(saved, null, 2)}\n`);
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
        result[key] = isPlainObject(value) && isPlainObject(base[key])
            ? deepMerge(base[key], value)
            : value;
    }
    return result;
}

// config.js defaults -> editMe.default -> editMe[guildId] -> saved /admin values
function getServerConfig(guildId) {
    const id = guildId ? String(guildId) : null;
    let config = editMe?.default || {};
    if (id && editMe?.[id]) config = deepMerge(config, editMe[id]);
    if (id && saved[id]) config = deepMerge(config, saved[id]);
    return config;
}

function getSavedConfig(guildId) {
    const id = guildId ? String(guildId) : null;
    return id && saved[id] ? saved[id] : {};
}

function setServerOverrides(guildId, patch) {
    if (!guildId) return;
    const id = String(guildId);
    saved[id] = deepMerge(saved[id] || {}, patch);
    save();
}

function resetServerOverrides(guildId) {
    if (!guildId) return;
    delete saved[String(guildId)];
    save();
}

function getServerCommandEnabled(guildId, commandName) {
    if (commandName === "admin" || commandName === "config") return true;
    const lockedGuild = GUILD_LOCKED_COMMANDS[commandName];
    if (lockedGuild && String(guildId) !== String(lockedGuild)) return false;
    if (COMMANDS[commandName] === false) return false;
    const config = getServerConfig(guildId);
    const value = config.commands?.[commandName];
    return typeof value === "boolean" ? value : true;
}

function isCommandInAnyServer(commandName) {
    return !GUILD_LOCKED_COMMANDS[commandName];
}

function getServerFeature(guildId, featureName) {
    const lockedGuild = GUILD_LOCKED_FEATURES[featureName];
    if (lockedGuild && String(guildId) !== String(lockedGuild)) return false;
    const config = getServerConfig(guildId);
    const value = config.features?.[featureName];
    if (typeof value === "boolean") return value;
    return FEATURES[featureName] === true;
}

function getSpeedrunPresetEnabled(guildId, presetName) {
    const lockedGuild = GUILD_LOCKED_SPEEDRUN_PRESETS[presetName];
    if (lockedGuild && String(guildId) !== String(lockedGuild)) return false;
    const config = getServerConfig(guildId);
    const value = config.speedrunPresets?.[presetName];
    return typeof value === "boolean" ? value : true;
}

function getEnabledWikiKeys(guildId) {
    const config = getServerConfig(guildId);
    if (Array.isArray(config.wikis) && config.wikis.length > 0) {
        return config.wikis.filter(key => WIKIS[key]);
    }
    return Object.keys(WIKIS);
}

function isWikiEnabled(guildId, wikiKey) {
    if (!wikiKey) return true;
    return getEnabledWikiKeys(guildId).includes(wikiKey);
}

function getDefaultWikiKey(guildId) {
    const config = getServerConfig(guildId);
    return config.defaultWiki && WIKIS[config.defaultWiki] ? config.defaultWiki : null;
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

function isAdminUser(userId) {
    return ADMIN_USER_IDS.map(String).includes(String(userId));
}

// Applies the saved profile to the bot's per-server profile. With changedKeys,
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

    if (Object.keys(options).length === 0) return;
    await guild.members.editMe({
        ...options,
        reason: "Per-server profile configured with /admin"
    });
}

module.exports = {
    getServerConfig,
    getSavedConfig,
    setServerOverrides,
    resetServerOverrides,
    getServerCommandEnabled,
    isCommandInAnyServer,
    getServerFeature,
    getSpeedrunPresetEnabled,
    getEnabledWikiKeys,
    isWikiEnabled,
    getDefaultWikiKey,
    getServerProfile,
    getTrackerRoleId,
    isAdminUser,
    applyServerProfile
};
