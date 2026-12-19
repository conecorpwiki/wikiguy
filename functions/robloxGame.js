const { fetch } = require("./utils.js");
const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags,
    SeparatorBuilder,
    SeparatorSpacingSize,
    StringSelectMenuBuilder,
    TextDisplayBuilder
} = require("discord.js");

// games.roblox.com hides moderated/private games behind placeholder text.
const PLACEHOLDER_NAME = "[TITLE UNAVAILABLE]";
const PLACEHOLDER_DESCRIPTION = "[DESCRIPTION UNAVAILABLE]";

// accepts a roblox game link (https://www.roblox.com/games/16732694052/Fisch)
// or a bare place id (16732694052).
function parsePlaceId(input) {
    const value = String(input ?? "").trim();
    const fromLink = value.match(/roblox\.com\/games\/(\d+)/i);
    if (fromLink) return fromLink[1];
    if (/^\d+$/.test(value)) return value;
    return null;
}

async function fetchJson(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Roblox API returned HTTP ${response.status} (${url})`);
    return response.json();
}

// thumbnails and the place list are nice-to-have: their failure must not take
// the whole command down.
async function fetchJsonOptional(url) {
    try {
        return await fetchJson(url);
    } catch (error) {
        console.warn(`Roblox API request failed (${url}):`, error.message);
        return null;
    }
}

function isPlaceholder(value, placeholder) {
    const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
    return normalized === "" || normalized === placeholder;
}

function getCreatorUrl(creator) {
    if (!creator?.id) return null;
    return creator.type === "Group"
        ? `https://www.roblox.com/communities/${creator.id}`
        : `https://www.roblox.com/users/${creator.id}/profile`;
}

function getGameUrl(placeId, canonicalUrlPath) {
    return canonicalUrlPath ? `https://www.roblox.com${canonicalUrlPath}` : `https://www.roblox.com/games/${placeId}`;
}

// resolves a place id or link to everything the /game card shows.
// returns { error: "invalid" } or { error: "not_found", placeId } on failure.
async function fetchRobloxGame(input) {
    const placeId = parsePlaceId(input);
    if (!placeId) return { error: "invalid" };

    const universeJson = await fetchJson(`https://apis.roblox.com/universes/v1/places/${placeId}/universe`);
    const universeId = universeJson?.universeId;
    if (!universeId) return { error: "not_found", placeId };

    const [gameJson, placesJson, iconJson, thumbnailJson] = await Promise.all([
        fetchJson(`https://games.roblox.com/v1/games?universeIds=${universeId}`),
        fetchJsonOptional(`https://develop.roblox.com/v2/universes/${universeId}/places?limit=100`),
        fetchJsonOptional(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${universeId}&returnPolicy=PlaceHolder&size=512x512&format=Png&isCircular=false`),
        fetchJsonOptional(`https://thumbnails.roblox.com/v1/games/multiget/thumbnails?universeIds=${universeId}&countPerUniverse=1&defaults=true&size=768x432&format=Png&isCircular=false`)
    ]);

    const game = gameJson?.data?.[0] || null;
    const places = Array.isArray(placesJson?.data) ? placesJson.data : null;
    const rootPlace = places?.find(place => place.isRootPlace === true) || null;

    const name = isPlaceholder(game?.name, PLACEHOLDER_NAME)
        ? (rootPlace?.name || "Unknown game")
        : game.name;
    const description = isPlaceholder(game?.description, PLACEHOLDER_DESCRIPTION)
        ? (rootPlace?.description || "")
        : game.description;

    const icon = iconJson?.data?.[0];
    const thumbnail = thumbnailJson?.data?.[0]?.thumbnails?.[0];

    return {
        placeId: String(placeId),
        universeId: String(universeId),
        name,
        description,
        creator: game?.creator?.id ? game.creator : null,
        iconUrl: icon?.state === "Completed" ? icon.imageUrl : null,
        thumbnailUrl: thumbnail?.state === "Completed" ? thumbnail.imageUrl : null,
        gameUrl: getGameUrl(placeId, game?.canonicalUrlPath),
        // the places endpoint includes the root place itself.
        subplaces: places ? places.filter(place => place.isRootPlace !== true).length : null,
        // kept for the subplace select on the card.
        places,
        rootPlaceId: String(game?.rootPlaceId || rootPlace?.id || placeId),
        created: rootPlace?.created || game?.created || null,
        updated: rootPlace?.updated || game?.updated || null
    };
}

// normalizes line breaks and quotes every line with "> ".
function toQuote(text) {
    const normalized = String(text || "")
        .replace(/\r\n?/g, "\n")
        // the api sometimes returns escaped newlines instead of real ones.
        .replace(/\\n/g, "\n")
        .trim();
    if (!normalized) return "";
    return normalized.split("\n").map(line => `> ${line}`).join("\n");
}

// splits text into chunks discord accepts, keeping every line break.
// a single line longer than the limit is hard-split.
function chunkText(text, maxLength = 3800) {
    const chunks = [];
    let current = [];

    const push = () => {
        if (current.length) {
            chunks.push(current.join("\n"));
            current = [];
        }
    };

    for (let line of String(text ?? "").split("\n")) {
        // a single line longer than the limit is hard-split.
        let wasSplit = false;
        while (line.length > maxLength) {
            push();
            chunks.push(line.slice(0, maxLength));
            line = line.slice(maxLength);
            wasSplit = true;
        }
        if (wasSplit && line === "") continue;

        // empty lines count too, so nothing is lost at a chunk boundary.
        if (current.length && [...current, line].join("\n").length > maxLength) push();
        current.push(line);
    }
    push();
    return chunks;
}

const MAX_SELECT_OPTIONS = 25;

// the select lists subplaces only; a string select holds at most 25 options.
// the root place is excluded by its flag and by its id.
function getSubplaceOptions(places, rootPlaceId = null) {
    const rootId = String(rootPlaceId ?? places?.find(place => place.isRootPlace === true)?.id ?? "");
    return sortPlaces(places || [])
        .filter(place => place.isRootPlace !== true && (!rootId || String(place.id) !== rootId))
        .slice(0, MAX_SELECT_OPTIONS)
        .map(place => ({
            label: String(place.name || `Place ${place.id}`).slice(0, 100),
            value: String(place.id),
            description: `ID ${place.id}`
        }));
}

function buildSubplacesSelectRow({ universeId, placeId, places, rootPlaceId = null }) {
    const options = getSubplaceOptions(places, rootPlaceId);
    if (options.length === 0) return null;
    return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(`game:place:${universeId}:${placeId}`)
            .setPlaceholder("View subplaces")
            .addOptions(options)
    );
}

function buildGameMessage(game) {
    const container = new ContainerBuilder();

    const creatorUrl = getCreatorUrl(game.creator);
    const creatorName = game.creator?.name || "Unknown developer";
    const verified = game.creator?.hasVerifiedBadge === true ? " <:verified:1583566791903281180>" : "";
    const byLine = creatorUrl ? `-# By **[${creatorName}](<${creatorUrl}>)**${verified}` : `-# By **${creatorName}**${verified}`;

    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`## ${game.name}\n${byLine}`)
    );

    const gallery = new MediaGalleryBuilder();
    let mediaCount = 0;
    if (game.iconUrl) {
        gallery.addItems(new MediaGalleryItemBuilder().setURL(game.iconUrl).setDescription("Icon"));
        mediaCount++;
    }
    if (game.thumbnailUrl) {
        gallery.addItems(new MediaGalleryItemBuilder().setURL(game.thumbnailUrl).setDescription("Thumbnail"));
        mediaCount++;
    }
    if (mediaCount > 0) container.addMediaGalleryComponents(gallery);

    // the full description as a quote, split into as many text displays as it needs.
    const description = toQuote(game.description);
    if (description) {
        for (const chunk of chunkText(description)) {
            container.addTextDisplayComponents(new TextDisplayBuilder().setContent(chunk));
        }
    }

    const divider = new SeparatorBuilder()
    divider.setDivider(true)
    divider.setSpacing(SeparatorSpacingSize.Large);

    const dateLine = [
        game.updated ? `**Updated:** ${discordTimestamp(game.updated, "R")}` : null,
        game.created ? `**Created:** ${discordTimestamp(game.created, "D")}` : null
    ].filter(Boolean).join("  •  ");
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent([
        `-# **Universe ID:** ${game.universeId}  •  **Subplaces:** ${game.subplaces === null ? "Unavailable" : game.subplaces}`,
        `-# ${dateLine}`
    ].filter(Boolean).join("\n")));

    // the rows sit outside the container, as top-level components. the select
    // shows one subplace at a time instead of every place at once, and carries
    // the ids the interaction handler needs.
    const rows = [];
    const selectRow = buildSubplacesSelectRow(game);
    if (selectRow) rows.push(selectRow);
    rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setLabel("View the game")
            .setStyle(ButtonStyle.Link)
            .setURL(game.gameUrl)
    ));

    return {
        content: "",
        components: [container, ...rows],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }
    };
}

// every place of a universe, the root place included.
async function fetchUniversePlaces(universeId) {
    const json = await fetchJson(`https://develop.roblox.com/v2/universes/${universeId}/places?limit=100`);
    return Array.isArray(json?.data) ? json.data : [];
}

// a place's own icon. roblox has no public wide-thumbnail endpoint for a
// single place, so the icon is the only image we can show for a subplace.
async function fetchPlaceIcon(placeId) {
    const json = await fetchJsonOptional(`https://thumbnails.roblox.com/v1/places/gameicons?placeIds=${placeId}&returnPolicy=PlaceHolder&size=512x512&format=Png&isCircular=false`);
    const icon = json?.data?.[0];
    return icon?.state === "Completed" ? icon.imageUrl : null;
}

// discord renders these as local dates/times in the reader's timezone.
function discordTimestamp(value, style = "R") {
    const time = new Date(value).getTime();
    if (!Number.isFinite(time)) return String(value);
    return `<t:${Math.floor(time / 1000)}:${style}>`;
}

function getPlaceMeta(place) {
    const meta = [`ID [${place.id}](<https://www.roblox.com/games/${place.id}>)`];
    if (place.updated) meta.push(`Updated ${discordTimestamp(place.updated, "R")}`);
    if (place.created) meta.push(`Created ${discordTimestamp(place.created, "D")}`);
    return `-# ${meta.join("  •  ")}`;
}

// root place first, then the most recently updated.
function sortPlaces(places) {
    return [...places].sort((a, b) => {
        if ((a.isRootPlace === true) !== (b.isRootPlace === true)) return a.isRootPlace === true ? -1 : 1;
        return new Date(b.updated || 0).getTime() - new Date(a.updated || 0).getTime();
    });
}

// one place on its own, reached from the select on a game card.
function buildPlaceDetailsMessage({ universeId, placeId, place, places, iconUrl = null }) {
    const container = new ContainerBuilder();
    const gameUrl = `https://www.roblox.com/games/${placeId}`;

    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `## ${place.name || `Place ${place.id}`}${place.isRootPlace === true ? " (root place)" : ""}`
    ));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(getPlaceMeta(place)));

    if (iconUrl) {
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                new MediaGalleryItemBuilder().setURL(iconUrl).setDescription("Icon")
            )
        );
    }

    const description = toQuote(place.description);
    if (description) {
        for (const chunk of chunkText(description)) {
            container.addTextDisplayComponents(new TextDisplayBuilder().setContent(chunk));
        }
    }

    const rows = [];
    const selectRow = buildSubplacesSelectRow({ universeId, placeId, places });
    if (selectRow) rows.push(selectRow);
    rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setLabel("View the game")
            .setStyle(ButtonStyle.Link)
            .setURL(gameUrl),
        new ButtonBuilder()
            .setLabel("Back to game")
            .setStyle(ButtonStyle.Secondary)
            .setCustomId(`game:back:${placeId}`)
    ));

    return {
        content: "",
        components: [container, ...rows],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }
    };
}

module.exports = { parsePlaceId, fetchRobloxGame, buildGameMessage, fetchUniversePlaces, fetchPlaceIcon, buildPlaceDetailsMessage };
