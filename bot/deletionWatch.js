// Periodically checks the DOORS Wiki's "Candidates for deletion" category and
// posts newly added pages to a Discord channel.
//
// How it works:
//   1. On bot ready (and then every DELETION_CHECK_INTERVAL_MS), it asks the
//      MediaWiki API for the current members of Category:Candidates_for_deletion.
//   2. It diffs the members against a small JSON state file (gitignored).
//      Anything that was not in the previous check counts as new. On a fresh
//      deployment (no state file) every current member counts as new, so the
//      first check is sent immediately; later checks run every DELETION_CHECK_INTERVAL_MS.
//   3. For each new page it fetches the rendered page HTML and reads the
//      reason from `.notice-template .doorswiki-deletion-reason`.
//   4. MediaWiki formatting inside the reason (bold, italic, links, code, ...)
//      rendered as HTML is converted to Discord markdown.
//   5. One message (chunked to respect Discord's 2000 char limit) is sent to
//      DELETION_CHANNEL_ID. If that channel is a forum channel, notifications go
//      into a dedicated "New pages for deletion" post (created on demand, unlocked
//      and reopened if necessary) instead of the forum itself. When
//      DELETION_ROLE_PING is set, the message starts
//      with a "-# <@&role>" subtext line below the heading and is sent silently
//      (MessageFlags.SuppressNotifications). Wiki text can never ping anyone.
//   6. If the check announces new candidates and members from the
//      previous check are still present, an extra plain message is sent afterwards
//      (no heading, no role ping): "[Name](<url>), [Name](<url>) have not been
//      deleted since the previous check." When the category is empty again after
//      having members, a plain "all files have been deleted. congrats!" is sent instead.
//   7. Every check also edits previously sent messages: candidates that
//      disappeared from the category get their line (or link in the stale
//      reminder) wrapped in ||~~...~~|| to comment them out. When a message's
//      edit would exceed Discord's 2000 char limit, the message is instead
//      overwritten with a summary ("N files are remaining [candidates for
//      deletion](<url>)").

const fs = require("fs");
const path = require("path");
const cheerio = require("cheerio");

const { fetch } = require("../functions/utils.js");
const { getServerWiki, getWatcherChannel, getWatcherInterval, getDeletionWiki } = require("../functions/serverConfig.js");
const { resolveStateFile } = require("../functions/monitorState.js");
const { getBotName } = require("./name.js");
const { MessageFlags, ChannelType } = require("discord.js");
const {
    WIKIS,
    DELETION_ROLE_PING,
    DELETION_WIKI,
    UPLOAD
} = require("../config.js");
const { getServerFeature } = require("../functions/serverConfig.js");

const CATEGORY_TITLE = "Category:Candidates_for_deletion";
let pollInProgress = false;
// API endpoint the current state file belongs to.
let stateWikiSource = null;
const STATE_FILE = resolveStateFile("deletion-watch-state.json", ["deletion-watch-state.json"]);
const MAX_MESSAGE_LENGTH = 2000;
const HEADER = "## New pages for deletion";
// When DELETION_CHANNEL_ID points at a forum channel, all notifications go into a
// single post with this title. The starter message is only sent when creating it.
const FORUM_POST_TITLE = "New pages for deletion";
const FORUM_STARTER_MESSAGE = "This post will notify future files that are candidates for deletion.";
// The category the watcher tracks; used in the overwrite summary below.
const CATEGORY_URL = "https://doorsgame.wiki/wiki/Category:Candidates_for_deletion";
// Plain message sent when the category becomes empty again.
const ALL_DELETED_MESSAGE = "all files have been deleted. congrats!";

function buildRemainingSummary(count) {
    return `${count} files are remaining [candidates for deletion](<${CATEGORY_URL}>)`;
}

const getBotUserAgent = () => `${getBotName()} Discord bot`;

let warnedMissingWiki = false;

function getDefaultWiki() {
    const wikiKey = getDeletionWiki(UPLOAD?.guildId);
    const configured = getServerWiki(UPLOAD?.guildId, wikiKey);
    if (configured) {
        warnedMissingWiki = false;
        return configured;
    }
    if (!warnedMissingWiki) {
        warnedMissingWiki = true;
        console.error(`deletionWatch: wiki "${wikiKey}" is not in this server's wiki catalogue; pick one in /setup or add it.`);
    }
    return null;
}

function getDeletionChannelId() {
    return getWatcherChannel(UPLOAD?.guildId, "deletion");
}

// Normalizes DELETION_ROLE_PING to the "<@&id>" form. Accepts "1570491422321148044",
// "<@&1570491422321148044>" and similar; returns null when the config is unset/empty.
function normalizeRolePing(value) {
    const raw = String(value || "").trim();
    if (!raw) return null;
    if (raw.includes("<@&")) return raw;
    return `<@&${raw}>`;
}

function rolePingId(rolePing) {
    return rolePing?.match(/\d+/)?.[0] || null;
}

function buildHeader(rolePing) {
    return rolePing ? `${HEADER}\n-# ${rolePing}` : HEADER;
}

// --- STATE FILE ---

// State shape:
// {
//   members: string[],             // wiki titles from the previous check
//   forumThreadId: string | null,  // forum post to post into, when DELETION_CHANNEL_ID is a forum
//   messages: [{ id, units: [{ title, text, struck }] }],
// }
// `messages` tracks messages the bot sent, so deleted candidates can be
// struck through (||~~...~~||) by editing those messages afterwards.

function loadState() {
    try {
        const raw = fs.readFileSync(STATE_FILE, "utf8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed?.members)) {
            const messages = Array.isArray(parsed.messages)
                ? parsed.messages.map(message => ({
                    id: String(message?.id || ""),
                    channelId: message?.channelId ? String(message.channelId) : null,
                    units: Array.isArray(message?.units)
                        ? message.units.map(unit => ({
                            title: String(unit?.title || ""),
                            text: String(unit?.text || ""),
                            struck: Boolean(unit?.struck),
                        }))
                        : [],
                })).filter(message => message.id)
                : [];
            return {
                members: parsed.members.map(String),
                forumThreadId: parsed.forumThreadId ? String(parsed.forumThreadId) : null,
                messages,
                wikiKey: parsed.wikiKey ? String(parsed.wikiKey) : null,
            };
        }
    } catch (err) {
        if (err.code !== "ENOENT") {
            console.warn("deletionWatch: failed to read state file, starting fresh:", err.message);
        }
    }
    return null;
}

function saveState(members, forumThreadId, messages) {
    const tempPath = `${STATE_FILE}.tmp`;
    try {
        fs.writeFileSync(tempPath, JSON.stringify({
            wikiKey: stateWikiSource,
            members,
            forumThreadId: forumThreadId || null,
            messages: messages || []
        }, null, 2));
        // Rename only after the write succeeded, so a failure keeps the last checkpoint.
        fs.renameSync(tempPath, STATE_FILE);
    } catch (err) {
        try {
            fs.rmSync(tempPath, { force: true });
        } catch {}
        console.error("deletionWatch: failed to write state file:", err.message);
    }
}

// --- FORUM POST ---

// Unlock and unarchive the post if it was closed, so notifications can keep flowing.
async function ensureOpen(thread) {
    try {
        if (thread.locked) await thread.setLocked(false);
        if (thread.archived) await thread.setArchived(false);
    } catch (err) {
        console.error("deletionWatch: failed to unlock/open forum post:", err.message);
    }
}

// Finds the "New pages for deletion" post in the forum channel, creating it if
// necessary. A stored post id is preferred; otherwise we search active and
// archived posts before giving up and creating a new one.
async function resolveForumPost(client, forumChannel, preferredId) {
    if (preferredId) {
        try {
            const thread = await client.channels.fetch(preferredId);
            if (thread && thread.parentId === forumChannel.id) {
                await ensureOpen(thread);
                return thread;
            }
        } catch (err) {
            console.warn("deletionWatch: stored forum post not found, searching for it:", err.message);
        }
    }

    const findIn = (result) => {
        // discord.js may return a Collection or a { threads } wrapper depending on version.
        const collection = result?.threads ?? result;
        return collection?.find?.(t => t.name === FORUM_POST_TITLE) || null;
    };

    let found = null;
    try {
        found = findIn(await forumChannel.threads.fetchActive());
    } catch (err) {
        console.warn("deletionWatch: failed to fetch active forum posts:", err.message);
    }

    if (!found) {
        try {
            found = findIn(await forumChannel.threads.fetchArchived({ limit: 50 }));
        } catch (err) {
            console.warn("deletionWatch: failed to fetch archived forum posts:", err.message);
        }
    }

    if (found) {
        await ensureOpen(found);
        return found;
    }

    try {
        return await forumChannel.threads.create({
            name: FORUM_POST_TITLE,
            message: { content: FORUM_STARTER_MESSAGE },
        });
    } catch (err) {
        console.error("deletionWatch: failed to create forum post:", err.message);
        return null;
    }
}

// --- WIKI API ---

async function getCategoryMembers(wikiConfig) {
    const members = [];
    let cmcontinue = null;

    // Follow MediaWiki continuation tokens so every member is collected; the
    // caller only commits the snapshot once this returns successfully.
    do {
        const params = new URLSearchParams({
            action: "query",
            list: "categorymembers",
            cmtitle: CATEGORY_TITLE,
            cmlimit: "500",
            format: "json",
        });
        if (cmcontinue) params.set("cmcontinue", cmcontinue);

        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
            headers: { "User-Agent": getBotUserAgent() },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);

        const json = await res.json();
        if (json.error) throw new Error(json.error.info || json.error.code || "MediaWiki error");
        if (!Array.isArray(json.query?.categorymembers)) {
            throw new Error("Unexpected MediaWiki response (no categorymembers)");
        }
        for (const member of json.query.categorymembers) {
            members.push({ title: member.title, ns: member.ns });
        }
        cmcontinue = json.continue?.cmcontinue || null;
    } while (cmcontinue);

    return members;
}

async function getDeletionReason(pageTitle, wikiConfig) {
    const url = pageUrl(pageTitle, "", wikiConfig);

    try {
        const res = await fetch(url, {
            headers: { "User-Agent": getBotUserAgent() },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);

        const $ = cheerio.load(await res.text());
        const reasonElement = $(".notice-template .doorswiki-deletion-reason").first();
        if (!reasonElement.length) return "No reason provided.";

        return inlineHtmlToDiscord(reasonElement.html(), wikiConfig.baseUrl) || "No reason provided.";
    } catch (err) {
        console.error(`deletionWatch: failed to fetch reason for "${pageTitle}":`, err.message);
        return "Could not fetch the reason from the page.";
    }
}

// --- MARKUP CONVERSION ---
// The reason arrives HTML-rendered from wikitext. Convert the formatting we
// care about into Discord markdown and flatten everything else to text.

function inlineHtmlToDiscord(html, baseUrl) {
    if (!html) return "";
    const $ = cheerio.load(html);

    function convertNode(node) {
        if (node.type === "text") return node.data;

        const children = (node.children || []).map(convertNode).join("");
        const trimmed = children.trim();

        switch (node.name) {
            case "b":
            case "strong":
                return trimmed ? `**${trimmed}**` : "";
            case "i":
            case "em":
                return trimmed ? `*${trimmed}*` : "";
            case "code":
            case "tt":
                return trimmed ? `\`${trimmed}\`` : "";
            case "s":
            case "del":
            case "strike":
                return trimmed ? `~~${trimmed}~~` : "";
            case "br":
                return " ";
            case "a": {
                let href = $(node).attr("href") || "";
                if (href && !/^https?:\/\//i.test(href)) {
                    try {
                        href = new URL(href, baseUrl).href;
                    } catch {
                        // keep href as-is
                    }
                }
                const text = trimmed.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
                return text && href ? `[${text}](<${href}>)` : children;
            }
            default:
                return children;
        }
    }

    let text = $("body").contents().map((_, node) => convertNode(node)).get().join("");

    // Safety net: convert any literal MediaWiki bold/italic markers that reach us unparsed.
    text = text
        .replace(/'''([^']+)'''/g, "**$1**")
        .replace(/''([^']+)''/g, "*$1*");

    return text.replace(/[ \t]+/g, " ").replace(/\n\s*/g, " ").trim();
}

// --- MESSAGE FORMATTING ---

function pageUrl(title, suffix, wikiConfig) {
    // Same title-to-URL shape as the rest of the bot: articlePath already
    // contains any /wiki/ segment.
    const encoded = String(title)
        .split(":")
        .map(part => encodeURIComponent(part.replace(/ /g, "_")))
        .join(":");
    return `${wikiConfig.articlePath}${encoded}${suffix || ""}`;
}

function displayTitle(title, ns) {
    // Strip the namespace prefix for non-article pages (e.g. "File:Icon lighter2.png" -> "Icon lighter2.png").
    if (ns && ns !== 0) {
        const index = title.indexOf(":");
        if (index !== -1) return title.slice(index + 1);
    }
    return title;
}

function isDefaultReason(reason) {
    return /^no reason provided\.?$/i.test(String(reason || "").trim());
}

function buildLine(member, reason, wikiConfig) {
    const display = displayTitle(member.title, member.ns);
    const link = `<${pageUrl(member.title, "", wikiConfig)}>`;
    const deleteLink = `<${pageUrl(member.title, "?action=delete", wikiConfig)}>`;
    const base = `* **[${display}](${link})** [(delete)](${deleteLink})`;
    return isDefaultReason(reason) ? base : `${base} — ${reason}`;
}

// Entries are comma-separated; only the final message carries the suffix.
// Returns [{ text, units }] so each sent message can be tracked for striking later.
function buildStaleReminderMessages(staleMembers, wikiConfig) {
    const entries = staleMembers.map(member => ({
        title: member.title,
        text: `[${displayTitle(member.title, member.ns)}](<${pageUrl(member.title, "", wikiConfig)}>)`,
    }));
    const suffix = " have not been deleted since the previous check.";

    const messages = [];
    let current = "";
    let currentUnits = [];
    for (const entry of entries) {
        const candidate = current ? `${current}, ${entry.text}` : entry.text;
        if (candidate.length + suffix.length > MAX_MESSAGE_LENGTH && current) {
            messages.push({ text: current, units: currentUnits });
            current = entry.text;
            currentUnits = [{ title: entry.title, text: entry.text, struck: false }];
        } else {
            current = candidate;
            currentUnits.push({ title: entry.title, text: entry.text, struck: false });
        }
    }
    if (current) {
        messages.push({ text: current + suffix, units: currentUnits });
    }
    return messages;
}

// items: [{ text, units }]. Returns [{ content, units }] chunks; continuation
// chunks carry no ping/heading, just the lines.
function chunkItems(header, items) {
    const chunks = [];
    let currentText = header;
    let currentUnits = [];

    for (const item of items) {
        const candidate = `${currentText}\n${item.text}`;
        if (candidate.length <= MAX_MESSAGE_LENGTH) {
            currentText = candidate;
            currentUnits.push(...item.units);
        } else {
            chunks.push({ content: currentText, units: currentUnits });
            // Continuation chunks carry no ping/heading, just the lines.
            currentText = item.text;
            currentUnits = [...item.units];
        }
    }

    if (currentText) chunks.push({ content: currentText, units: currentUnits });
    return chunks;
}

// Wraps the lines/links of candidates that disappeared from the category in
// ||~~...~~|| by editing the previously sent messages. Returns the messages
// that still have unstruck units (fully struck ones are dropped from tracking).
async function strikeDeletedCandidates(target, messages, currentMemberSet, client) {
    const updated = [];

    for (const message of messages) {
        const units = message.units || [];
        const pending = units.filter(unit => !unit.struck && !currentMemberSet.has(unit.title));

        if (!pending.length) {
            if (units.some(unit => !unit.struck)) updated.push(message);
            continue;
        }

        try {
            // Edit the message where it actually lives, not wherever the
            // watcher points now.
            let channel = target;
            if (message.channelId && message.channelId !== target.id && client) {
                channel = await client.channels.fetch(message.channelId).catch(() => target);
            }

            const fetched = await channel.messages.fetch(message.id);
            if (!fetched) throw new Error("message not found");
            message.channelId = channel.id;

            let content = fetched.content;
            for (const unit of pending) {
                // Idempotency: never double-wrap if a previous edit went through
                // but the strike was not persisted to the state file.
                if (content.includes(`||~~${unit.text}~~||`)) {
                    unit.struck = true;
                    continue;
                }
                if (content.includes(unit.text)) {
                    content = content.replace(unit.text, `||~~${unit.text}~~||`);
                }
                unit.struck = true;
            }

            // Discord rejects edits whose content exceeds the 2000 char limit.
            // When striking would push the message over the limit, overwrite
            // the whole message with a summary of the category instead.
            if (content.length > MAX_MESSAGE_LENGTH) {
                content = buildRemainingSummary(currentMemberSet.size);
                units.forEach(unit => { unit.struck = true; });
            }

            if (content !== fetched.content) await fetched.edit(content);
        } catch (err) {
            if (err.code === 10008) {
                // The message is gone for good.
                console.warn(`deletionWatch: message ${message.id} no longer exists, dropping it from tracking.`);
                units.forEach(unit => { unit.struck = true; });
            } else {
                // Transient failure: keep the record so the edit is retried.
                console.warn(`deletionWatch: could not edit message ${message.id}, will retry:`, err.message);
            }
        }

        if (units.some(unit => !unit.struck)) updated.push(message);
    }

    return updated;
}

// Fetches the configured channel and, for forum channels, resolves the shared
// "New pages for deletion" post. Returns null on failure (caller retries next check).
async function resolveTarget(client, state) {
    let channel;
    try {
        channel = await client.channels.fetch(getDeletionChannelId());
    } catch (err) {
        console.error("deletionWatch: failed to fetch channel:", err.message);
        return null;
    }

    // The destination must stay in the upload server.
    if (channel?.guildId && String(channel.guildId) !== String(UPLOAD?.guildId)) {
        console.error(`deletionWatch: channel ${channel.id} is not in the configured server; skipping.`);
        return null;
    }

    if (channel?.type === ChannelType.GuildForum) {
        const post = await resolveForumPost(client, channel, state?.forumThreadId);
        if (!post) return null;
        return { target: post, forumThreadId: post.id };
    }

    return { target: channel, forumThreadId: state?.forumThreadId };
}

// --- MAIN CHECK ---

async function checkForNewCandidates(client) {
    const wikiConfig = getDefaultWiki();
    if (!wikiConfig) {
        console.error("deletionWatch: no wiki configured, skipping check.");
        return;
    }

    let members;
    try {
        members = await getCategoryMembers(wikiConfig);
    } catch (err) {
        console.error("deletionWatch: failed to fetch category members:", err.message);
        return;
    }

    const titles = members.map(member => member.title);
    const currentMemberSet = new Set(titles);
    const state = loadState();
    // A different wiki source starts a fresh baseline, so notices from the old
    // wiki are neither struck nor suppressed by the new one.
    stateWikiSource = wikiConfig.apiEndpoint;
    const sameWiki = state?.wikiKey === stateWikiSource;
    const previousMembers = sameWiki ? state.members : null; // null = fresh deployment
    let trackedMessages = sameWiki ? state.messages : [];

    // No state file means a fresh deployment: every current member counts as new,
    // so the first check is sent immediately instead of seeding silently.
    const previous = new Set(previousMembers || []);
    const newMembers = members.filter(member => !previous.has(member.title));

    const rolePing = normalizeRolePing(DELETION_ROLE_PING);
    const roleId = rolePingId(rolePing);
    // Mentions are disabled so wiki text cannot ping anyone; only the configured
    // role may be mentioned, and even then the message is sent silently.
    const allowedMentions = roleId ? { parse: [], roles: [roleId] } : { parse: [] };
    const sendOptions = rolePing ? { flags: [MessageFlags.SuppressNotifications] } : {};

    const hasPendingStrike = trackedMessages.some(message =>
        message.units.some(unit => !unit.struck && !currentMemberSet.has(unit.title))
    );

    if (newMembers.length === 0) {
        const wantsAllDeleted = members.length === 0 && previousMembers?.length > 0;
        // Nothing to announce or strike: quiet check, just refresh member list.
        if (!wantsAllDeleted && !hasPendingStrike) {
            saveState(titles, state?.forumThreadId, trackedMessages);
            return;
        }

        const resolved = await resolveTarget(client, state);
        if (!resolved) {
            saveState(titles, state?.forumThreadId, trackedMessages);
            return;
        }
        if (resolved.target?.isTextBased?.()) {
            trackedMessages = await strikeDeletedCandidates(resolved.target, trackedMessages, currentMemberSet, client);
            if (wantsAllDeleted) {
                try {
                    await resolved.target.send({
                        content: ALL_DELETED_MESSAGE,
                        allowedMentions: { parse: [] },
                    });
                } catch (err) {
                    console.error("deletionWatch: failed to send all-deleted message:", err.message);
                }
            }
        }
        saveState(titles, resolved.forumThreadId, trackedMessages);
        return;
    }

    const items = [];
    for (const member of newMembers) {
        const reason = await getDeletionReason(member.title, wikiConfig);
        let line = buildLine(member, reason, wikiConfig);
        if (line.length > MAX_MESSAGE_LENGTH) line = `${line.slice(0, MAX_MESSAGE_LENGTH - 3)}...`;
        items.push({
            text: line,
            units: [{ title: member.title, text: line.replace(/^\*\s+/, ""), struck: false }],
        });
    }

    const resolved = await resolveTarget(client, state);
    if (!resolved) return; // state is not saved, so the next check retries

    const { target, forumThreadId } = resolved;
    if (!target?.isTextBased?.()) {
        console.error("deletionWatch: configured channel is missing or not text-based.");
        saveState(titles, forumThreadId, trackedMessages);
        return;
    }

    // Strike through deleted candidates in the previously sent messages first,
    // so edits land before the new announcement.
    if (hasPendingStrike) {
        trackedMessages = await strikeDeletedCandidates(target, trackedMessages, currentMemberSet, client);
    }

    for (const chunk of chunkItems(buildHeader(rolePing), items)) {
        try {
            const message = await target.send({ content: chunk.content, allowedMentions, ...sendOptions });
            if (message?.id) trackedMessages.push({ id: message.id, channelId: message.channelId, units: chunk.units });
        } catch (err) {
            console.error("deletionWatch: failed to send message:", err.message);
        }
    }

    // Candidates from the previous check that are still in the category (files and articles).
    // Sent after the announcement, without role ping or heading.
    const staleMembers = members.filter(member => previous.has(member.title));
    for (const staleMessage of buildStaleReminderMessages(staleMembers, wikiConfig)) {
        try {
            const message = await target.send({ content: staleMessage.text, allowedMentions: { parse: [] } });
            if (message?.id) trackedMessages.push({ id: message.id, channelId: message.channelId, units: staleMessage.units });
        } catch (err) {
            console.error("deletionWatch: failed to send stale reminder:", err.message);
        }
    }

    // Save state only after the announcement was attempted so a failure retries next check.
    saveState(titles, forumThreadId, trackedMessages);
}

function startDeletionWatch(client) {    // Reschedules itself so /admin changes (channel, interval, enabled) apply
    // without a restart - even when no channel was configured at startup.
    const loop = async () => {
        if (getDeletionChannelId() && getServerFeature(UPLOAD?.guildId, "deletionWatch") && !pollInProgress) {
            pollInProgress = true;
            try {
                await checkForNewCandidates(client);
            } catch (error) {
                console.error("deletionWatch: check failed:", error.message);
            } finally {
                pollInProgress = false;
            }
        }
        const delay = Math.min(2 ** 31 - 1, Math.max(60 * 1000, Number(getWatcherInterval(UPLOAD?.guildId, "deletion")) || 5 * 60 * 1000));
        setTimeout(loop, delay);
    };
    loop();
    console.log(`deletionWatch: watching ${CATEGORY_TITLE}.`);
}

module.exports = {
    startDeletionWatch,
    checkForNewCandidates,
    inlineHtmlToDiscord,
    buildLine,
    displayTitle,
    chunkItems,
    normalizeRolePing,
    buildHeader,
    isDefaultReason,
    resolveForumPost,
    ensureOpen,
    buildStaleReminderMessages,
    strikeDeletedCandidates,
    buildRemainingSummary,
};
