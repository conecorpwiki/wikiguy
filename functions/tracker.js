const fs = require("fs");
const path = require("path");
const { COMMANDS, UPLOAD } = require("../config.js");
const { PermissionFlagsBits } = require("discord.js");
const { getServerFeature, getTrackerRoleId, getVisitPingRoleId, getTrackerConfig, getTrackerDistributions, getConfiguredGuildIds, getTrackerRoutes } = require("./serverConfig.js");
const { resolveStateFile } = require("./monitorState.js");

const statePath = resolveStateFile("visitchecker.json", [path.join("tracker", "visitchecker.json")]);
let lastAnnouncedVisits = {};
let firstLaunch = false;
const activeChecks = new Set();
const channelCache = new Map();
const warnedChannels = new Set();

function loadState() {
    if (!fs.existsSync(statePath)) {
        fs.mkdirSync(path.dirname(statePath), { recursive: true });
        fs.writeFileSync(statePath, "{}\n");
    }

    lastAnnouncedVisits = JSON.parse(fs.readFileSync(statePath, "utf8"));
    firstLaunch = Object.keys(lastAnnouncedVisits).length === 0;
}

function saveState() {
    const tempPath = `${statePath}.tmp`;
    try {
        fs.writeFileSync(tempPath, `${JSON.stringify(lastAnnouncedVisits, null, 2)}\n`);
        // Rename only after the write succeeded, so a failure keeps the last snapshot.
        fs.renameSync(tempPath, statePath);
    } catch (error) {
        try {
            fs.rmSync(tempPath, { force: true });
        } catch {}
        throw error;
    }
}

// Old state entries only had a name/lastVisit/lastUpdatedTimestamp. They have
// no baselines for places, notifications or update history, so treat them like
// a first launch instead of announcing everything as new.
function isLegacyRecord(record) {
    return record &&
        typeof record.placeIds === "undefined" &&
        typeof record.lastObservedUpdateTimestamp === "undefined" &&
        typeof record.notificationsSuppressedUntil === "undefined";
}

function isConfigured() {
    const games = getGames();
    // A ping role is optional: without one the tracker posts without pings.
    return games.length > 0 &&
        games.every(game =>
            game.channelId && !game.channelId.startsWith("DISCORD_") &&
            game.universeId && !game.universeId.startsWith("ROBLOX_")
        );
}

// Distribution entries are a universe ID string or an object:
//   { "universeId": "123", "update": true, "visit": true,
//     "updatePing": true, "visitPing": false, "frequency": 1000000 }
// update/visit default to true; pings default to update-only. A legacy "ping"
// key applies to both.
function normalizeGame(channelId, entry) {
    const isObject = entry && typeof entry === "object";
    const universeId = isObject ? (entry.universeId || entry.id) : entry;
    return {
        channelId: String(channelId),
        universeId: String(universeId || ""),
        updatePing: isObject ? (entry.updatePing ?? entry.ping) !== false : true,
        visitPing: isObject ? (entry.visitPing ?? entry.ping) === true : false,
        announceUpdates: isObject ? (entry.updateSet ?? entry.update) !== false : true,
        announceVisits: isObject ? (entry.visitSet ?? entry.visit) !== false : true,
        frequency: isObject && Number(entry.frequency) > 0 ? Number(entry.frequency) : null
    };
}

function getGames() {
    const distribution = getTrackerDistributions();
    if (distribution && typeof distribution === "object" && Object.keys(distribution).length > 0) {
        return Object.entries(distribution).flatMap(([channelId, universes]) => {
            const entries = Array.isArray(universes) ? universes : [universes];
            return entries.map(entry => normalizeGame(channelId, entry));
        }).filter(game => game.universeId && game.channelId);
    }

    // Backward-compatible support for the original channelId/universeId format.
    const legacy = getTrackerConfig();
    const universeIds = Array.isArray(legacy?.universeId) ? legacy.universeId : [legacy?.universeId];
    const channelIds = Array.isArray(legacy?.channelId) ? legacy.channelId : [legacy?.channelId];

    return universeIds
        // A single channel can be shared by every configured universe.
        .map((universeId, index) => normalizeGame(
            channelIds[index] || (channelIds.length === 1 ? channelIds[0] : "") || "",
            universeId
        ))
        .filter(game => game.universeId && game.channelId);
}

async function fetchJson(url, options = {}) {
    // Bound the whole request (including the body read).
    const response = await fetch(url, { ...options, signal: options?.signal ?? AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText} (${url})`);
    return response.json();
}

function formatMinutes(milliseconds) {
    return Math.max(1, Math.ceil(milliseconds / 60_000));
}

// games.roblox.com hides private universes behind generic placeholders. The
// cookie-free v2 places endpoint (the one used for update detection) still
// returns the real root-place name, so use it as the display-name fallback.
function isPlaceholderName(value) {
    const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
    return normalized === "" ||
        normalized === "[TITLE UNAVAILABLE]" ||
        normalized === "[UNKNOWN]";
}

function resolveGameName(gamesName, rootPlaceName) {
    if (!isPlaceholderName(gamesName)) return gamesName;
    if (!isPlaceholderName(rootPlaceName)) return rootPlaceName;
    return gamesName || rootPlaceName || "Unavailable game";
}

function getUpdateBatchWindowMs(settings = getTrackerConfig()) {
    const value = Number(settings.updateBatchWindowMs);
    return Number.isFinite(value) && value > 0 ? value : 5 * 60 * 1000;
}

function getUpdatePingAfterMs(settings = getTrackerConfig()) {
    const value = Number(settings.updatePingAfterMs);
    return Number.isFinite(value) && value >= 0 ? value : 2 * 60 * 60 * 1000;
}

async function flushUpdateBatch(channel, record, now, canPing = true, settings = getTrackerConfig(channel.guildId)) {
    const pending = Array.isArray(record.pendingUpdates) ? record.pendingUpdates : [];
    if (pending.length === 0) return false;

    const notificationsSuppressedUntil = new Date(record.notificationsSuppressedUntil || 0).getTime();
    if (Number.isFinite(notificationsSuppressedUntil) && now < notificationsSuppressedUntil) return false;

    const latestObservedAt = new Date(pending[pending.length - 1].created).getTime();
    const batchWindow = getUpdateBatchWindowMs(settings);
    if (Number.isFinite(latestObservedAt) && now - latestObservedAt < batchWindow) return false;

    const batch = [];
    let batchStart = null;
    for (const update of pending) {
        const updateTime = new Date(update.created).getTime();
        if (batchStart !== null && updateTime - batchStart > batchWindow) break;
        if (batchStart === null) batchStart = updateTime;
        batch.push(update);
    }

    const firstUpdate = batch[0];
    const lastUpdate = batch[batch.length - 1];
    const span = Math.max(0, new Date(lastUpdate.created).getTime() - new Date(firstUpdate.created).getTime());
    const message = batch.length > 1
        ? `**${record.name}** updated ${batch.length} times within ${formatMinutes(span)} minutes!`
        : `**${record.name}** updated <t:${Math.floor(new Date(firstUpdate.created).getTime() / 1000)}:R>!`;

    const previousUpdateAt = record.lastNotifiedUpdateAt ? new Date(record.lastNotifiedUpdateAt).getTime() : null;
    const longEnoughSinceUpdate = previousUpdateAt !== null &&
        new Date(firstUpdate.created).getTime() - previousUpdateAt >= getUpdatePingAfterMs(settings);
    const roleId = getTrackerRoleId(channel.guildId);
    await channel.send(`${canPing && batch.length === 1 && longEnoughSinceUpdate && roleId ? `<@&${roleId}> ` : ""}${message}`);

    record.lastNotifiedUpdateAt = lastUpdate.created;
    record.pendingUpdates = pending.slice(batch.length);
    return true;
}

async function checkTracker(client, game) {
    const { universeId, channelId, updatePing = true, visitPing = false, announceUpdates = true, announceVisits = true, frequency: gameFrequency } = game;
    if (activeChecks.has(universeId)) return;
    activeChecks.add(universeId);

    try {
        const gameResponse = await fetchJson(`https://games.roblox.com/v1/games?universeIds=${encodeURIComponent(universeId)}`);
        const gameData = gameResponse.data?.[0];
        if (!gameData) {
            console.error(`No game data for Universe ID ${universeId}`);
            return;
        }

        const placesResponse = await fetchJson(`https://develop.roblox.com/v2/universes/${encodeURIComponent(universeId)}/places`);
        const places = placesResponse.data || [];
        const currentPlaceMap = places.reduce((map, place) => {
            map[place.id] = place.name;
            return map;
        }, {});
        const currentPlaceIds = Object.keys(currentPlaceMap).map(Number);
        // The v2 endpoint gives each place its own `updated` timestamp. Root place
        // changes drive the usual "game updated" message; subplace changes get
        // their own no-ping announcement, so they are compared per place.
        const currentPlaceUpdates = places.reduce((map, place) => {
            if (place.updated) map[place.id] = place.updated;
            return map;
        }, {});
        const rootPlace = places.find(place => place.isRootPlace === true);
        const latestRootUpdate = rootPlace?.updated || null;
        const gameName = resolveGameName(gameData.name, rootPlace?.name);

        // Checkpoints are per destination channel, so one channel's update does
        // not consume another channel's announcement.
        const stateKey = `${channelId}:${universeId}`;
        let record = lastAnnouncedVisits[stateKey] || {};
        let hasChanges = false;
        const seedBaseline = firstLaunch || isLegacyRecord(record);
        if (seedBaseline && typeof record.lastUpdatedTimestamp !== "undefined") {
            delete record.lastUpdatedTimestamp;
            hasChanges = true;
        }
        // When seeding, adopt the current places and their timestamps as the
        // baseline so they are not announced as new/updated.
        const previousPlaceIds = seedBaseline ? currentPlaceIds : (record.placeIds || []);
        const newPlaceIds = currentPlaceIds.filter(id => !previousPlaceIds.includes(id));
        const seedPlaceUpdates = typeof record.placeUpdates === "undefined";
        const previousPlaceUpdates = seedPlaceUpdates ? currentPlaceUpdates : (record.placeUpdates || {});
        const updatedPlaces = (seedBaseline || seedPlaceUpdates) ? [] : places.filter(place =>
            place.updated &&
            typeof previousPlaceUpdates[place.id] === "string" &&
            new Date(place.updated).getTime() > new Date(previousPlaceUpdates[place.id]).getTime()
        );
        const rootUpdates = updatedPlaces.filter(place => place.isRootPlace === true);
        const subplaceUpdates = updatedPlaces.filter(place => place.isRootPlace !== true);
        record.placeUpdates = currentPlaceUpdates;
        if (seedPlaceUpdates) hasChanges = true;

        let channel = channelCache.get(channelId);
        if (!channel) {
            try {
                channel = await client.channels.fetch(channelId);
                channelCache.set(channelId, channel);
            } catch (error) {
                if (!warnedChannels.has(channelId)) {
                    warnedChannels.add(channelId);
                    console.warn(`Tracker: cannot access channel ${channelId} (${error.message}); skipping it.`);
                }
                return;
            }
        }

        // One poll serves both aspects; each part checks its own feature and
        // the per-aspect channel lists from /setup (null = every route).
        const canVisit = getServerFeature(channel.guildId, 'visitTracker');
        const canUpdate = getServerFeature(channel.guildId, 'updateTracker');
        if (!canVisit && !canUpdate) return;
        const settings = getTrackerConfig(channel.guildId);
        const canVisitHere = canVisit && (!Array.isArray(settings.visitChannels) || settings.visitChannels.includes(channelId));
        const canUpdateHere = canUpdate && (!Array.isArray(settings.updateChannels) || settings.updateChannels.includes(channelId));
        if (!canVisitHere && !canUpdateHere) return;

        // A route saved in another server cannot steer this channel's feed.
        const route = getTrackerRoutes().get(channelId);
        if (route?.ownerGuildId && route.ownerGuildId !== String(channel.guildId)) {
            if (!warnedChannels.has(`owner:${channelId}`)) {
                warnedChannels.add(`owner:${channelId}`);
                console.warn(`Tracker: route for channel ${channelId} belongs to another server; skipping it.`);
            }
            return;
        }

        const pingRoleId = getTrackerRoleId(channel.guildId);
        const visitPingRoleId = getVisitPingRoleId(channel.guildId);

        // Posting needs Send Messages (or Send Messages in Threads).
        const permissions = channel.permissionsFor?.(client.user);
        const requiredPermission = channel.isThread?.()
            ? PermissionFlagsBits.SendMessagesInThreads
            : PermissionFlagsBits.SendMessages;
        if (permissions && !permissions.has(requiredPermission)) {
            if (!warnedChannels.has(channelId)) {
                warnedChannels.add(channelId);
                console.warn(`Tracker: missing ${requiredPermission === PermissionFlagsBits.SendMessagesInThreads ? "Send Messages in Threads" : "Send Messages"} in channel ${channelId}; skipping it.`);
            }
            return;
        }

        if (record.name !== gameName) {
            record.name = gameName;
            hasChanges = true;
        }
        if (typeof record.lastVisit === "undefined") {
            record.lastVisit = 0;
            hasChanges = true;
        }
        if (seedBaseline && typeof record.notificationsSuppressedUntil === "undefined") {
            const seedFrequency = Number(gameFrequency || settings.frequency || 10000);
            record.lastVisit = Math.floor(gameData.visits / seedFrequency) * seedFrequency;
            record.notificationsSuppressedUntil = new Date(Date.now() + getUpdatePingAfterMs(settings)).toISOString();
            hasChanges = true;
        }
        if (newPlaceIds.length > 0) {
            record.placeIds = currentPlaceIds;
            hasChanges = true;
            if (canUpdateHere && announceUpdates) {
                const newPlacesList = newPlaceIds.map(id => {
                    const name = currentPlaceMap[id] || `Unknown Place (${id})`;
                    return `- [${name}](<https://www.roblox.com/games/${id}>)`;
                }).join("\n");
                await channel.send(`**${record.name}** has ${newPlaceIds.length} new subplace${newPlaceIds.length > 1 ? "s" : ""}!\n${newPlacesList}`);
            }
        } else {
            record.placeIds = currentPlaceIds;
        }

        if (latestRootUpdate && typeof record.lastObservedUpdateTimestamp === "undefined") {
            record.lastObservedUpdateTimestamp = latestRootUpdate;
            record.lastNotifiedUpdateAt = seedBaseline
                ? new Date(Date.now() - getUpdatePingAfterMs(settings)).toISOString()
                : latestRootUpdate;
            record.pendingUpdates = [];
            hasChanges = true;
        }

        if (rootUpdates.length > 0) {
            record.pendingUpdates = rootUpdates.reduce((pending, place) => [
                ...pending,
                { created: place.updated }
            ].filter((version, index, versions) =>
                index === versions.findIndex(candidate => candidate.created === version.created)
            ), Array.isArray(record.pendingUpdates) ? record.pendingUpdates : []);
            record.lastObservedUpdateTimestamp = rootUpdates.reduce((latest, place) =>
                !latest || new Date(place.updated).getTime() > new Date(latest).getTime()
                    ? place.updated
                    : latest
            , record.lastObservedUpdateTimestamp);
            hasChanges = true;
        }

        if (Array.isArray(record.pendingUpdates) && record.pendingUpdates.length > 0) {
            if (canUpdateHere && announceUpdates) {
                if (await flushUpdateBatch(channel, record, Date.now(), updatePing && Boolean(pingRoleId), settings)) hasChanges = true;
            } else {
                // Nothing will be posted: drop the queue so it cannot flood later.
                record.pendingUpdates = [];
                hasChanges = true;
            }
        }

        if (subplaceUpdates.length > 0) {
            for (const place of subplaceUpdates) {
                const when = `<t:${Math.floor(new Date(place.updated).getTime() / 1000)}:R>`;
                if (canUpdateHere && announceUpdates) {
                    await channel.send(`**${record.name}**'s subplace [${place.name || `Place ${place.id}`}](<https://www.roblox.com/games/${place.id}>) updated ${when}!`);
                }
            }
            hasChanges = true;
        }

        const frequency = Number(gameFrequency || settings.frequency);
        const notificationsSuppressedUntil = new Date(record.notificationsSuppressedUntil || 0).getTime();
        const notificationsReady = !Number.isFinite(notificationsSuppressedUntil) || Date.now() >= notificationsSuppressedUntil;
        if (notificationsReady && Number.isFinite(frequency) && frequency > 0) {
            const nextMilestone = Math.floor(gameData.visits / frequency) * frequency;
            // Compare the reached milestone with the last one announced, so a
            // changed frequency is not skipped.
            if (nextMilestone > record.lastVisit) {
                record.lastVisit = nextMilestone;
                hasChanges = true;
                if (canVisitHere && announceVisits) {
                    // No role configured means no pings at all.
                    const roleId = visitPing && visitPingRoleId ? visitPingRoleId : null;
                    await channel.send(`${roleId ? `<@&${roleId}> ` : ""}**${record.name}** has reached **${nextMilestone.toLocaleString()}** visits!`);
                }
            }
        }

        if (hasChanges) {
            lastAnnouncedVisits[stateKey] = record;
            saveState();
        }

        console.log(`${record.name}: ${gameData.visits} visits, Places: ${currentPlaceIds.length}, Root Updated: ${latestRootUpdate || "n/a"}`);
    } catch (error) {
        console.error(`Error checking Universe ID ${universeId}:`, error.message);
    } finally {
        activeChecks.delete(universeId);
    }
}

function startTracker(client) {
    if (COMMANDS.tracker === false) return;

    client.once("ready", () => {
        loadState();
        let warned = false;

        // Reschedules itself so /admin changes (interval, distribution) apply
        // without a restart.
        const loop = async () => {
            if (!isConfigured()) {
                if (!warned) {
                    warned = true;
                    console.warn("Tracker is enabled, but TRACKER is not configured; tracker checks are paused.");
                }
            } else {
                // Work is selected per destination server: any server that
                // enabled the tracker gets its channels checked.
                const trackerGuilds = [
                    getTrackerConfig().guildId,
                    UPLOAD?.guildId,
                    ...getConfiguredGuildIds()
                ].filter(Boolean);
                if (trackerGuilds.some(id => getServerFeature(id, "visitTracker") || getServerFeature(id, "updateTracker"))) {
                    warned = false;
                    for (const game of getGames()) await checkTracker(client, game);
                }
            }
            const delay = Math.min(2 ** 31 - 1, Math.max(60 * 1000, Number(getTrackerConfig().intervalMs) || 3 * 60 * 1000));
            setTimeout(loop, delay);
        };
        loop();
    });
}

module.exports = { startTracker, normalizeGame };
