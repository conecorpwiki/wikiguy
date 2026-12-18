const fs = require("fs");
const path = require("path");
const {
    AttachmentBuilder,
    ContainerBuilder,
    GuildScheduledEventEntityType,
    GuildScheduledEventPrivacyLevel,
    GuildScheduledEventStatus,
    MessageFlags,
    PermissionFlagsBits,
    TextDisplayBuilder
} = require("discord.js");
const { COMMANDS, UPLOAD } = require("../config.js");
const { getServerFeature, getTrackerRoleId, getEventTrackerConfig, getTrackerConfig, getTrackerDistributions, getConfiguredGuildIds, getTrackerRoutes } = require("./serverConfig.js");
const { resolveStateFile } = require("./monitorState.js");

const statePath = resolveStateFile("eventchecker.json", [path.join("tracker", "eventchecker.json")]);
let state = {};
const activeChecks = new Set();
const channelCache = new Map();
const warnedChannels = new Set();
const warnedGuilds = new Set();
const guildsCache = { at: 0, value: [] };
const scheduledEventsCache = new Map();
const thumbnailUrlCache = new Map();
const imageBufferCache = new Map();
let cycleInProgress = false;

function loadState() {
    if (!fs.existsSync(statePath)) {
        fs.mkdirSync(path.dirname(statePath), { recursive: true });
        fs.writeFileSync(statePath, "{}\n");
    }

    state = JSON.parse(fs.readFileSync(statePath, "utf8"));
}

function saveState() {
    const tempPath = `${statePath}.tmp`;
    try {
        fs.writeFileSync(tempPath, `${JSON.stringify(state, null, 2)}\n`);
        // Rename only after the write succeeded, so a failure keeps the last snapshot.
        fs.renameSync(tempPath, statePath);
    } catch (error) {
        try {
            fs.rmSync(tempPath, { force: true });
        } catch {}
        throw error;
    }
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function retryDelayMs(response, attempt) {
    const retryAfter = response?.headers?.get?.("retry-after");
    if (retryAfter) {
        const seconds = Number(retryAfter);
        if (Number.isFinite(seconds)) return Math.max(1000, Math.min(60_000, seconds * 1000));
        const date = Date.parse(retryAfter);
        if (Number.isFinite(date)) return Math.max(1000, Math.min(60_000, date - Date.now()));
    }
    return Math.min(30_000, 500 * (2 ** (attempt - 1))) + Math.floor(Math.random() * 250);
}

// Roblox does not expose a client-side rate limiter, so retry 429/5xx with
// backoff (honouring Retry-After) instead of spamming the endpoint every poll.
async function fetchWithRetry(url, label = url) {
    const attempts = Math.max(1, Math.min(5, Number(getEventTrackerConfig().fetchRetryAttempts) || 3));
    for (let attempt = 1; attempt <= attempts; attempt++) {
        let response;
        try {
            // Bound each attempt, including the body read.
            response = await fetch(url, { signal: AbortSignal.timeout(15000) });
        } catch (error) {
            if (attempt === attempts) throw error;
            await sleep(retryDelayMs(null, attempt));
            continue;
        }
        if (response.ok) return response;
        if ((response.status === 429 || response.status >= 500) && attempt < attempts) {
            const delay = retryDelayMs(response, attempt);
            console.warn(
                `[event tracker] ${response.status} from ${label}; retrying in ${Math.ceil(delay / 1000)}s ` +
                `(${attempt}/${attempts})`
            );
            await sleep(delay);
            continue;
        }
        throw new Error(`${response.status} ${response.statusText} (${url})`);
    }
}

async function fetchJson(url) {
    const response = await fetchWithRetry(url);
    return response.json();
}

async function getGuildsCached(client) {
    if (Date.now() - guildsCache.at < 60_000 && guildsCache.value.length) return guildsCache.value;
    // client.guilds.fetch() returns partial OAuth2Guilds (no members manager),
    // so use the full Guild objects cached at READY.
    const guilds = [...client.guilds.cache.values()];
    guildsCache.value = guilds;
    guildsCache.at = Date.now();
    return guildsCache.value;
}

async function fetchScheduledEventsCached(guild) {
    const cached = scheduledEventsCache.get(guild.id);
    if (cached && Date.now() - cached.at < 60_000) return cached.value;
    const events = await guild.scheduledEvents.fetch();
    scheduledEventsCache.set(guild.id, { at: Date.now(), value: events });
    return events;
}

// Distribution entries can be a plain universe ID string or an object with an
// optional `ping: false` to suppress role pings for that universe.
function normalizeGame(channelId, entry) {
    const isObject = entry && typeof entry === "object";
    const universeId = isObject ? (entry.universeId || entry.id) : entry;
    return {
        channelId: String(channelId),
        universeId: String(universeId || ""),
        ping: isObject ? entry.ping !== false : true
    };
}

function getGames() {
    const configured = getEventTrackerConfig().distribution;
    const distribution = configured && typeof configured === "object" && Object.keys(configured).length > 0
        ? configured
        : getTrackerDistributions();
    if (!distribution || typeof distribution !== "object") return [];

    return Object.entries(distribution).flatMap(([channelId, universes]) => {
        const entries = Array.isArray(universes) ? universes : [universes];
        return entries.map(entry => normalizeGame(channelId, entry));
    }).filter(game =>
        game.universeId && game.channelId &&
        !game.channelId.startsWith("DISCORD_") &&
        !game.universeId.startsWith("ROBLOX_")
    );
}

function getRoleId(guildId) {
    const candidates = [
        guildId ? getTrackerRoleId(guildId) : null,
        guildId ? getEventTrackerConfig(guildId).roleId : null,
        getEventTrackerConfig().roleId,
        getTrackerConfig()?.roleId
    ];
    return candidates.find(id =>
        typeof id === "string" && id && !id.startsWith("DISCORD_")
    ) || null;
}

async function canManageServerEvents(guild) {
    if (!guild?.members) return false;
    let member = guild.members.me;
    if (!member) {
        try {
            member = await guild.members.fetchMe();
        } catch {
            return false;
        }
    }
    return Boolean(member?.permissions?.has?.(
        PermissionFlagsBits.CreateEvents | PermissionFlagsBits.ManageEvents
    ));
}

function getIntervalMs() {
    const value = Number(getEventTrackerConfig().intervalMs);
    return Number.isFinite(value) && value > 0 ? value : 5 * 60 * 1000;
}

function getMaxPages() {
    const value = Number(getEventTrackerConfig().maxPages);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 10;
}

function getEndsBefore() {
    if (typeof getEventTrackerConfig().endsBefore === "string" && getEventTrackerConfig().endsBefore) {
        return getEventTrackerConfig().endsBefore;
    }
    const days = Number(getEventTrackerConfig().lookaheadDays);
    // Bounded so an extreme value cannot produce an invalid date.
    const lookahead = Number.isFinite(days) && days > 0 ? Math.min(days, 36500) : 365;
    return new Date(Date.now() + lookahead * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function getPastEventGraceDays() {
    const value = Number(getEventTrackerConfig().pastEventGraceDays);
    return Number.isFinite(value) && value >= 0 ? Math.min(value, 36500) : 7;
}

function getEndsAfter() {
    if (typeof getEventTrackerConfig().endsAfter === "string" && getEventTrackerConfig().endsAfter) {
        return getEventTrackerConfig().endsAfter;
    }
    return new Date(Date.now() - getPastEventGraceDays() * 24 * 60 * 60 * 1000)
        .toISOString().slice(0, 10);
}

function isConfigured() {
    return getGames().length > 0;
}

// The public v2 endpoint is cursor-paginated (`limit` + `cursor`) and returns
// past events too, so follow cursors up to a safe cap and de-duplicate by id.
async function fetchEvents(universeId) {
    // Only request events that could still matter; without endsAfter the API
    // returns the universe's entire history and burns through pages/rate limit.
    const params = new URLSearchParams({
        endsBefore: getEndsBefore(),
        endsAfter: getEndsAfter(),
        visibility: getEventTrackerConfig().visibility || "public",
        limit: "100"
    });

    const events = [];
    const seenIds = new Set();
    let cursor = "";
    for (let page = 0; page < getMaxPages(); page++) {
        if (cursor) params.set("cursor", cursor);
        else params.delete("cursor");

        const url = `https://apis.roblox.com/virtual-events/v2/universes/${encodeURIComponent(universeId)}/experience-events?${params}`;
        const response = await fetchJson(url);
        const batch = Array.isArray(response.data) ? response.data : [];
        for (const event of batch) {
            if (event?.id && !seenIds.has(event.id)) {
                seenIds.add(event.id);
                events.push(event);
            }
        }

        const next = response.nextPageCursor;
        if (!next || next === cursor || batch.length === 0) break;
        cursor = next;
    }
    return events;
}

// create.roblox.com/store/asset/{mediaId} is client-rendered and exposes no
// static image URL. The same media ID works with the cookie-free thumbnails
// API, which returns a direct rbxcdn image URL for that asset.
async function getEventImageUrl(mediaId) {
    if (!mediaId) return null;
    const key = String(mediaId);
    if (thumbnailUrlCache.has(key)) return thumbnailUrlCache.get(key);
    try {
        const params = new URLSearchParams({
            assetIds: String(mediaId),
            returnPolicy: "PlaceHolder",
            size: "420x420",
            format: "Png",
            isCircular: "false"
        });
        const response = await fetchJson(`https://thumbnails.roblox.com/v1/assets?${params}`);
        const items = Array.isArray(response.data) ? response.data : [];
        const image = items.find(item => item.state === "Completed") || items[0];
        const url = image?.imageUrl || null;
        if (url) thumbnailUrlCache.set(key, url);
        return url;
    } catch (error) {
        console.warn(`Could not fetch event thumbnail ${mediaId}:`, error.message);
        return null;
    }
}

// rbxcdn answers HEAD requests with 404, so an external thumbnail URL can be
// rejected by Discord's image proxy. Downloading the PNG and attaching it
// guarantees the thumbnail renders; fall back to the raw URL if that fails.
async function downloadImage(url, label) {
    if (imageBufferCache.has(url)) return imageBufferCache.get(url);
    try {
        const response = await fetchWithRetry(url, label);
        const contentType = response.headers?.get?.("content-type") || "";
        const name = contentType.includes("jpeg") || contentType.includes("jpg")
            ? "event-thumbnail.jpg"
            : "event-thumbnail.png";
        const image = { url, name, buffer: Buffer.from(await response.arrayBuffer()) };
        if (imageBufferCache.size > 50) {
            imageBufferCache.delete(imageBufferCache.keys().next().value);
        }
        imageBufferCache.set(url, image);
        return image;
    } catch (error) {
        console.warn(`Could not download ${label}:`, error.message);
        return { url, buffer: null };
    }
}

async function getEventImage(mediaId) {
    const url = await getEventImageUrl(mediaId);
    if (!url) return null;
    return downloadImage(url, `event thumbnail ${mediaId}`);
}

// Events without a custom thumbnail (`thumbnails: null`) still get an image:
// use the experience icon for the event's universe as a fallback.
async function getUniverseIconImage(universeId) {
    const key = `icon:${universeId}`;
    const cached = thumbnailUrlCache.get(key);
    if (cached) return downloadImage(cached, `icon for universe ${universeId}`);
    try {
        const params = new URLSearchParams({
            universeIds: String(universeId),
            size: "512x512",
            format: "Png",
            isCircular: "false"
        });
        const response = await fetchJson(`https://thumbnails.roblox.com/v1/games/icons?${params}`);
        const items = Array.isArray(response.data) ? response.data : [];
        const item = items.find(entry => entry.state === "Completed") || items[0];
        if (!item?.imageUrl) return null;
        thumbnailUrlCache.set(key, item.imageUrl);
        return downloadImage(item.imageUrl, `icon for universe ${universeId}`);
    } catch (error) {
        console.warn(`Could not fetch icon for universe ${universeId}:`, error.message);
        return null;
    }
}

function toUnixSeconds(value) {
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function getEventCategory(event) {
    const categories = Array.isArray(event.eventCategories) ? event.eventCategories : [];
    const ranked = [...categories].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
    return ranked[0]?.category || event.eventCategories?.category || "event";
}

function getEventTime(event) {
    return {
        startUtc: event.eventTime?.startUtc || event.startTime || null,
        endUtc: event.eventTime?.endUtc || event.endTime || null
    };
}

function escapeMarkdown(value) {
    return String(value ?? "").replace(/([\\*_\[\]`~>])/g, "\\$1");
}

function truncate(value, max) {
    const text = String(value ?? "");
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Discord markdown needs a `>` on every line of a blockquote, so a description
// like "this\nand this" renders as two quoted lines instead of one.
function quoteLines(value) {
    return String(value ?? "")
        .split(/\r?\n/)
        .map(line => `> ${line}`)
        .join("\n");
}

function shouldAnnounce(event, endUtc) {
    const endMs = new Date(endUtc).getTime();
    if (!Number.isFinite(endMs)) return true;
    return endMs + getPastEventGraceDays() * 24 * 60 * 60 * 1000 >= Date.now();
}

// An event is "started" once its start time has passed but it has not ended.
function isEventLive(startUtc, endUtc, now) {
    const start = new Date(startUtc).getTime();
    const end = new Date(endUtc).getTime();
    return Number.isFinite(start) && start <= now && (!Number.isFinite(end) || end > now);
}

function getScheduledEventOptions(event) {
    const { startUtc, endUtc } = getEventTime(event);
    const start = new Date(startUtc);
    // External events require an end time; fall back to a two-hour event.
    const fallbackEnd = new Date(start.getTime() + 2 * 60 * 60 * 1000);
    const requestedEnd = endUtc ? new Date(endUtc) : fallbackEnd;
    const end = Number.isFinite(requestedEnd.getTime()) && requestedEnd > start
        ? requestedEnd
        : fallbackEnd;

    return {
        name: truncate(event.title || event.displayTitle || "Roblox event", 100),
        scheduledStartTime: start,
        scheduledEndTime: end,
        privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
        entityType: GuildScheduledEventEntityType.External,
        entityMetadata: {
            location: truncate(`https://www.roblox.com/events/${event.id}`, 100)
        },
        description: truncate(
            event.description || event.displayDescription || event.subtitle || "",
            1000
        ),
        reason: `Roblox event ${event.id}`
    };
}

// Only upcoming or still-running Roblox events can have a Discord scheduled
// event; Discord rejects a start time that is already in the past.
function needsScheduledEvent(event, now) {
    const { startUtc, endUtc } = getEventTime(event);
    const start = new Date(startUtc).getTime();
    const end = new Date(endUtc).getTime();
    const grace = getPastEventGraceDays() * 24 * 60 * 60 * 1000;
    return (Number.isFinite(start) && start > now - grace) ||
        (Number.isFinite(end) && end > now);
}

function scheduledEventNeedsUpdate(discordEvent, options) {
    return discordEvent.name !== options.name ||
        (discordEvent.description || "") !== options.description ||
        discordEvent.scheduledStartTimestamp !== options.scheduledStartTime.getTime() ||
        discordEvent.scheduledEndTimestamp !== options.scheduledEndTime.getTime() ||
        (discordEvent.entityMetadata?.location || "") !== options.entityMetadata.location;
}

// One mapping per guild, so the same Roblox event can be mirrored in several
// servers. Older state files used a single flat map, which is adopted here.
function getGuildEventMap(record, guildId) {
    if (!record.discordEvents || typeof record.discordEvents !== "object") {
        record.discordEvents = {};
    }
    const values = Object.values(record.discordEvents);
    if (values.length > 0 && values.every(value => typeof value === "string")) {
        record.discordEvents = { [guildId]: record.discordEvents };
    }
    if (!record.discordEvents[guildId] || typeof record.discordEvents[guildId] !== "object") {
        record.discordEvents[guildId] = {};
    }
    return record.discordEvents[guildId];
}

// Runs on every poll, including the first one. A Discord event is matched by
// its persisted ID first and by its Roblox event link second, so a lost state
// file or a reschedule can never produce a duplicate. Only mismatched details
// are edited; unchanged events are left alone.
async function reconcileDiscordEvents(guild, events, mapping) {
    let existing;
    try {
        existing = await fetchScheduledEventsCached(guild);
    } catch (error) {
        console.warn("Could not list Discord scheduled events:", error.message);
        return;
    }

    const byId = new Map();
    const byLocation = new Map();
    for (const discordEvent of existing.values()) {
        byId.set(discordEvent.id, discordEvent);
        const location = discordEvent.entityMetadata?.location;
        if (location) byLocation.set(location, discordEvent);
    }

    const now = Date.now();
    for (const event of events) {
        if (!needsScheduledEvent(event, now)) continue;

        const options = getScheduledEventOptions(event);
        const location = options.entityMetadata.location;
        const mapped = byId.get(mapping[event.id]);
        const discordEvent = mapped || byLocation.get(location);

        if (!discordEvent) {
            // Cannot recreate an event whose start time has already passed.
            if (options.scheduledStartTime.getTime() <= now) continue;
            try {
                const created = await guild.scheduledEvents.create(options);
                mapping[event.id] = created.id;
                byId.set(created.id, created);
                byLocation.set(location, created);
                // Keep the cached collection in sync so the next check reuses it.
                scheduledEventsCache.delete(guild.id);
                console.log(`Created Discord scheduled event ${created.id} for Roblox event ${event.id}`);
            } catch (error) {
                console.warn(`Could not create Discord scheduled event for Roblox event ${event.id}:`, error.message);
            }
            continue;
        }

        // Adopt an existing event when the state file lost its mapping.
        if (mapping[event.id] !== discordEvent.id) mapping[event.id] = discordEvent.id;
        // Discord won't let us edit events that already started or ended, with
        // one exception: an active event whose Roblox time moved into the
        // future can have its scheduled time corrected.
        if (typeof discordEvent.isScheduled === "function" && !discordEvent.isScheduled()) {
            const movedToFuture = options.scheduledStartTime.getTime() > Date.now();
            if (discordEvent.status !== GuildScheduledEventStatus.Active || !movedToFuture) continue;
        }
        if (!scheduledEventNeedsUpdate(discordEvent, options)) continue;
        try {
            await guild.scheduledEvents.edit(discordEvent.id, options);
            scheduledEventsCache.delete(guild.id);
            byId.set(discordEvent.id, {
                ...discordEvent,
                name: options.name,
                description: options.description,
                scheduledStartTimestamp: options.scheduledStartTime.getTime(),
                scheduledEndTimestamp: options.scheduledEndTime.getTime(),
                entityMetadata: { ...discordEvent.entityMetadata, location }
            });
            console.log(`Updated Discord scheduled event ${discordEvent.id} for Roblox event ${event.id}`);
        } catch (error) {
            console.warn(`Could not update Discord scheduled event ${discordEvent.id} for Roblox event ${event.id}:`, error.message);
        }
    }
}

function buildEventComponents(event, status, imageUrl, pingRoleId) {
    const { startUtc, endUtc } = getEventTime(event);
    const title = event.title || event.displayTitle || "Untitled event";
    const subtitle = event.subtitle || event.displaySubtitle || "";
    const description = event.description || event.displayDescription || "";
    const start = toUnixSeconds(startUtc);
    const end = toUnixSeconds(endUtc);

    // Role ping + status stays on its own line above the container, with the
    // status text immediately to the right of the mention.
    const pingMention = pingRoleId ? `<@&${pingRoleId}> ` : "";
    const statusLine = `-# ${pingMention}**${status}** · ${getEventCategory(event)}`;
    const lines = [
        `## [${escapeMarkdown(title)}](https://www.roblox.com/events/${event.id})`,
        subtitle ? `-# ${truncate(subtitle, 500)}` : "",
        `Starts ${start ? `<t:${start}:R>` : "TBA"} · Ends ${end ? `<t:${end}:R>` : "TBA"}`,
        description ? quoteLines(truncate(description, 2500)) : ""
    ].filter(Boolean);

    // Components v2 allows 4,000 characters of text across the whole message.
    const content = truncate(lines.join("\n"), Math.max(1, 3950 - statusLine.length));

    const components = [new TextDisplayBuilder().setContent(statusLine)];
    if (imageUrl) {
        components.push(new ContainerBuilder()
            .addSectionComponents((section) => section
                .addTextDisplayComponents((textDisplay) => textDisplay.setContent(content))
                .setThumbnailAccessory((thumbnail) => thumbnail
                    .setURL(imageUrl)
                    .setDescription(`${title} event thumbnail`)
                )
            )
        );
    } else {
        components.push(new ContainerBuilder()
            .addTextDisplayComponents((textDisplay) => textDisplay.setContent(content))
        );
    }

    return components;
}

async function checkEventTracker(client, game, extraGames = []) {
    const { universeId, channelId, ping = true } = game;
    if (activeChecks.has(universeId)) return;
    activeChecks.add(universeId);

    try {
        const events = await fetchEvents(universeId);
        const record = state[universeId] || {};
        const previousEvents = record.events && typeof record.events === "object" ? record.events : {};
        const seedBaseline = record.seeded !== true;

        let channel = channelCache.get(channelId);
        if (!channel) {
            try {
                channel = await client.channels.fetch(channelId);
                channelCache.set(channelId, channel);
            } catch (error) {
                if (!warnedChannels.has(channelId)) {
                    warnedChannels.add(channelId);
                    console.warn(`Event tracker: cannot access channel ${channelId} (${error.message}); continuing without announcements.`);
                }
                // Calendar reconciliation and other destinations do not need
                // this channel, so keep going.
                channel = null;
            }
        }

        if (channel) {
            // A route saved in another server cannot steer this channel's feed.
            const route = getTrackerRoutes().get(channelId);
            if (route?.ownerGuildId && route.ownerGuildId !== String(channel.guildId)) {
                if (!warnedChannels.has(`owner:${channelId}`)) {
                    warnedChannels.add(`owner:${channelId}`);
                    console.warn(`Event tracker: route for channel ${channelId} belongs to another server; skipping it.`);
                }
                return;
            }
        }

        // Mirror scheduled events in every server where they are enabled, not
        // just the server holding the announcement channel.
        const enabledGuilds = [];
        try {
            const guilds = await getGuildsCached(client);
            for (const guild of guilds) {
                if (getTrackerConfig()?.guildId && String(guild.id) !== String(getTrackerConfig().guildId)) continue;
                if (!getServerFeature(guild.id, 'discordEvents') && getEventTrackerConfig(guild.id).createDiscordEvents !== true) continue;
                if (await canManageServerEvents(guild)) {
                    enabledGuilds.push(guild);
                } else if (!warnedGuilds.has(guild.id)) {
                    warnedGuilds.add(guild.id);
                    console.warn(
                        `Event tracker cannot create Discord scheduled events in guild ${guild.id}: ` +
                        "missing Manage Events / Create Events permission."
                    );
                }
            }
        } catch (error) {
            console.warn("Could not list guilds for event sync:", error.message);
        }

        const snapshot = {};
        const announcements = [];
        const now = Date.now();
        for (const event of events) {
            const { startUtc, endUtc } = getEventTime(event);
            const mediaId = Array.isArray(event.thumbnails)
                ? (event.thumbnails.find(media => media.rank === 0) || event.thumbnails[0])?.mediaId
                : event.thumbnails?.mediaId;
            const isLive = isEventLive(startUtc, endUtc, now);

            snapshot[event.id] = {
                startUtc,
                endUtc,
                title: event.title || event.displayTitle || "",
                subtitle: event.subtitle || event.displaySubtitle || "",
                description: event.description || event.displayDescription || "",
                category: getEventCategory(event),
                mediaId: mediaId || null,
                startedAnnounced: isLive
            };

            // First look at a universe (or a fresh state file) is a baseline:
            // historical events are recorded silently, not announced.
            if (seedBaseline) continue;

            const previous = previousEvents[event.id];
            const justStarted = Boolean(previous) && !previous.startedAnnounced && isLive;
            const datesChanged = Boolean(previous) &&
                (previous.startUtc !== startUtc || previous.endUtc !== endUtc);
            const status = !previous
                ? "New event"
                : justStarted
                    ? "Event started"
                    : datesChanged
                        ? "Event updated"
                        : null;
            if (!status || !shouldAnnounce(event, endUtc)) continue;

            announcements.push({ event, status, mediaId });
        }

        record.events = snapshot;
        record.seeded = true;
        state[universeId] = record;

        // Reconcile on every poll (including launch/baseline), in every enabled
        // server, so an announced event with no calendar entry gets one.
        for (const guild of enabledGuilds) {
            await reconcileDiscordEvents(guild, events, getGuildEventMap(record, guild.id));
        }
        // Persist before sending: if a send fails, the next poll must not ping
        // the role a second time for the same event or duplicate its calendar entry.
        saveState();

        // Announce to every destination channel, not just the first one.
        const destinations = channel ? [channel] : [];
        for (const extra of extraGames) {
            let extraChannel = channelCache.get(extra.channelId);
            if (!extraChannel) {
                try {
                    extraChannel = await client.channels.fetch(extra.channelId);
                    channelCache.set(extra.channelId, extraChannel);
                } catch (error) {
                    if (!warnedChannels.has(extra.channelId)) {
                        warnedChannels.add(extra.channelId);
                        console.warn(`Event tracker: cannot access channel ${extra.channelId} (${error.message}); skipping it.`);
                    }
                }
            }
            if (extraChannel) destinations.push(extraChannel);
        }

        for (const { event, status, mediaId } of announcements) {
            let image = mediaId ? await getEventImage(mediaId) : null;
            // Many events have no custom thumbnail: fall back to the game icon.
            if (!image?.buffer) {
                const icon = await getUniverseIconImage(universeId);
                if (icon?.buffer) image = icon;
            }
            const files = image?.buffer
                ? [new AttachmentBuilder(image.buffer, { name: image.name })]
                : [];
            const thumbnailUrl = image?.buffer
                ? `attachment://${image.name}`
                : image?.url || null;

            for (const destination of destinations) {
                if (!getServerFeature(destination.guildId, 'eventTracker')) continue;
                const destinationRoleId = ping ? getRoleId(destination.guildId) : null;
                await destination.send({
                    components: buildEventComponents(event, status, thumbnailUrl, destinationRoleId),
                    files,
                    flags: MessageFlags.IsComponentsV2,
                    allowedMentions: destinationRoleId
                        ? { parse: [], roles: [destinationRoleId] }
                        : { parse: [] }
                }).catch(error => console.warn(`Event tracker: failed to post in ${destination.id}:`, error.message));
            }
        }

        console.log(`Events for ${universeId}: ${events.length} checked, ${announcements.length} announced`);
    } catch (error) {
        console.error(`Error checking events for Universe ID ${universeId}:`, error.message);
    } finally {
        activeChecks.delete(universeId);
    }
}

function startEventTracker(client) {
    if (COMMANDS.tracker === false || getEventTrackerConfig().enabled === false) return;
    if (!isConfigured()) {
        console.warn("Event tracker is enabled, but EVENT_TRACKER/TRACKER has no event universes configured yet; polling will start once one is saved.");
    }

    client.once("ready", () => {
        loadState();

        // Stagger universes instead of firing them all at the same instant,
        // and never start a new cycle while retries from the last one are pending.
        const runCycle = async () => {
            if (cycleInProgress) return;
            cycleInProgress = true;
            try {
                // Nothing to poll for unless a destination server enabled the
                // event tracker or Discord scheduled events.
                const trackerGuilds = [
                    getTrackerConfig().guildId,
                    UPLOAD?.guildId,
                    ...getConfiguredGuildIds()
                ].filter(Boolean);
                const anyEnabled = trackerGuilds.some(id =>
                    getServerFeature(id, "eventTracker") || getServerFeature(id, "discordEvents")
                );
                if (!anyEnabled) return;

                // One check per universe, delivered to every destination channel.
                const groups = new Map();
                for (const game of getGames()) {
                    if (!groups.has(game.universeId)) groups.set(game.universeId, []);
                    groups.get(game.universeId).push(game);
                }

                const configuredStagger = Number(getEventTrackerConfig().requestStaggerMs);
                const stagger = Number.isFinite(configuredStagger) && configuredStagger >= 0
                    ? configuredStagger
                    : 750;
                for (const group of groups.values()) {
                    await checkEventTracker(client, group[0], group.slice(1));
                    if (stagger) await sleep(stagger);
                }
            } finally {
                cycleInProgress = false;
            }
        };

        // Reschedules itself so /admin interval changes apply without a restart.
        const loop = async () => {
            await runCycle();
            const delay = Math.min(2 ** 31 - 1, Math.max(60 * 1000, Number(getIntervalMs()) || 5 * 60 * 1000));
            setTimeout(loop, delay);
        };

        loop();
    });
}

module.exports = { startEventTracker };
