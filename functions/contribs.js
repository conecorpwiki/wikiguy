const { fetch, assertJsonResponse } = require("./utils.js");
const { EMOJIS } = require("../config.js");
const { getBotUserAgent } = require("../bot/name.js");
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");

// The ContributionScores extension is checked once per wiki (6h cache).
const extensionCache = new Map();
const EXTENSION_CACHE_MS = 6 * 60 * 60 * 1000;

async function hasContributionScores(wikiConfig) {
    if (!wikiConfig?.apiEndpoint) return false;
    const cached = extensionCache.get(wikiConfig.apiEndpoint);
    if (cached && Date.now() < cached.expiresAt) return cached.supported;

    let supported = false;
    try {
        const params = new URLSearchParams({
            action: "query",
            format: "json",
            formatversion: "2",
            meta: "siteinfo",
            siprop: "extensions"
        });
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params}`, {
            headers: { "User-Agent": getBotUserAgent() },
            signal: AbortSignal.timeout(5000)
        });
        if (res.ok) {
            const extensions = (await res.json()).query?.extensions || [];
            supported = extensions.some(extension =>
                String(extension.name || "").toLowerCase() === "contributionscores"
            );
        }
    } catch (error) {
        console.warn("Failed to check the ContributionScores extension:", error.message);
    }

    extensionCache.set(wikiConfig.apiEndpoint, { supported, expiresAt: Date.now() + EXTENSION_CACHE_MS });
    return supported;
}

async function getContributionScores(wikiConfig, days = "7", emojiId = null) {
    try {
        const params = new URLSearchParams({
            action: "parse",
            format: "json",
            text: `{{Special:ContributionScores/10/${days}}}`,
            prop: "text",
            disablelimitreport: "true"
        });

        const url = `${wikiConfig.apiEndpoint}?${params.toString()}`;
        const res = await fetch(url, { headers: { "User-Agent": getBotUserAgent() } });
        await assertJsonResponse(res);
        const json = await res.json();
        const html = json.parse?.text?.["*"];

        if (!html) return {
            title: "Special:ContributionScores",
            result: "No content available."
        };

        // basic regex to pull the username and score from the html table
        const rows = html.split('<tr class="">');
        rows.shift(); // remove header

        // mediawiki Contribution Scores extension: 0 = all time
        // https://www.mediawiki.org/wiki/Extension:Contribution_Scores
        const periodLabel = days === "0" ? "all time" : `the past ${days} days`;

        let dataSummary = `## Edit leaderboard for [${wikiConfig.name}](${wikiConfig.articlePath}Special:ContributionScores)\n`;
        dataSummary += `-# Top 10 users over ${periodLabel}\n`;
        
        // extract raw data into an array
        const userData = rows.map((row) => {
            const user = row.match(/<bdi>(.*?)<\/bdi>/)?.[1] || "Unknown";
            const stats = [...row.matchAll(/>([\d,]+)\s*<\/td>/g)];
            
            // grab the score (index 1) and edits (index 3)
            const score = stats[1] ? stats[1][1].replace(/,/g, '') : "0";
            const edits = stats[3] ? stats[3][1] : "0";
            
            return { user, score, edits };
        });
        
        // find the character length of the highest number (e.g., "100" = 3)
        const maxScoreLength = Math.max(...userData.map(d => d.score.length), 1);
        const maxEditLength = Math.max(...userData.map(d => d.edits.length), 1);
        
        // loop through the data and build the string with padding
        userData.forEach((data, i) => {
            const paddedScore = data.score.padStart(maxScoreLength, ' ');
            const paddedEdits = data.edits.padStart(maxEditLength, ' ');
            const usernamePath = encodeURIComponent(data.user.trim().replace(/\s+/g, "_"));
        
            const scoreEmojiId = emojiId || EMOJIS?.contribs;
            const scoreEmoji = scoreEmojiId ? `<:playerpoint:${scoreEmojiId}> ` : "";
            dataSummary += `${i + 1}. ${scoreEmoji}\`${paddedScore}\`    ✏️ \`${paddedEdits}\`    **[@${data.user}](${wikiConfig.articlePath}User:${usernamePath})**\n`;
        });

        if (!dataSummary) return {
            title: "Special:ContributionScores",
            result: "No content available."
        };

        return {
            title: "Special:ContributionScores",
            result: dataSummary
        };
    } catch (err) {
        console.error("Error fetching leaderboard:", err);
        return { error: "Failed to fetch leaderboard data." };
    }
}

async function handleContribScoresRequest(request, { toggleContribScore, WIKIS, buildPageEmbed, botToAuthorMap, pruneMap, MessageFlags, wikiConfig: requestedWikiConfig = null, category = "7", emoji = null }) {
    if (!toggleContribScore) {
        await request.reply({ content: 'Contribution scores are currently disabled.', flags: MessageFlags.Ephemeral });
        return;
    }
    const isInteraction = typeof request.deferReply === 'function';
    const wikiKey = isInteraction
        ? request.options.getString('wiki') || (Object.keys(WIKIS).length === 1 ? Object.keys(WIKIS)[0] : null)
        : null;
    const wikiConfig = requestedWikiConfig || WIKIS[wikiKey];

    if (!wikiConfig) {
       await request.reply({ content: 'Unknown wiki selection.', flags: MessageFlags.Ephemeral });
       return;
    }

    if (!(await hasContributionScores(wikiConfig))) {
        await request.reply({ content: 'Contribution scores are not available on this wiki (the ContributionScores extension is missing).', flags: MessageFlags.Ephemeral });
        return;
    }

    try {
        if (isInteraction) {
            const ephemeral = request.options.getBoolean('ephemeral');
            await request.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});
        }
        const result = await getContributionScores(wikiConfig, category, emoji);
        
        if (result.error) {
            if (isInteraction) return await request.editReply({ content: result.error });
            return await request.reply({ content: result.error });
        } else {
            const container = buildPageEmbed(result.title, result.result, null, wikiConfig);
            // a button-only embed returns just the action row.
            if (typeof container.addActionRowComponents === "function") {
                container.addActionRowComponents(new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId("contribs:help")
                        .setLabel("What does this mean?")
                        .setStyle(ButtonStyle.Secondary)
                ));
            }
            const payload = {
                components: [container],
                flags: MessageFlags.IsComponentsV2
            };
            const response = isInteraction
                ? await request.editReply(payload)
                : await request.reply(payload);
            if (response && response.id) {
                if (request.user?.id) {
                    botToAuthorMap.set(response.id, request.user.id);
                    pruneMap(botToAuthorMap);
                }
            }
            return response;
        }
    } catch (err) {
        console.error("Error in handleContribScoresRequest:", err);
        if (err?.code === 10062) {
            console.error("Failed to respond to contribution scores: interaction expired or was already acknowledged.");
            return;
        }
        try {
            if (isInteraction && (request.deferred || request.replied)) {
                await request.editReply({ content: "An error occurred while fetching contribution scores." });
            } else {
                await request.reply({ content: "An error occurred while fetching contribution scores.", flags: MessageFlags.Ephemeral });
            }
        } catch (secondaryErr) {
            console.error("Failed to send error reply:", secondaryErr);
        }
    }
}

module.exports = { getContributionScores, handleContribScoresRequest, hasContributionScores };

