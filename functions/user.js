const cheerio = require("cheerio");
const { fetch, assertJsonResponse } = require("./utils.js");
const { getPageData } = require("./page.js");
const { getBotName, getBotUserAgent } = require("../bot/name.js");

// Socials are read from the wiki being used (Fischipedia exposes the
// queryuserprofilev2 list; other wikis simply return nothing useful).
async function getUserSocials(username, wikiConfig) {
    if (!wikiConfig?.apiEndpoint) return null;
    try {
        const params = new URLSearchParams({ action: "query", format: "json", list: "queryuserprofilev2", user_name: username });
        const response = await fetch(`${wikiConfig.apiEndpoint}?${params}`, {
            headers: { "User-Agent": getBotUserAgent() },
            signal: AbortSignal.timeout(5000)
        });
        if (!response.ok) return null;

        const json = await response.json();
        if (json.error) return null;

        // This extension returns query as an array.
        const entry = Array.isArray(json.query) ? json.query[0] : json.query;
        if (!entry || typeof entry !== "object") return null;
        // Only useful when a Discord social exists.
        return entry["profile-discord"] ? entry : null;
    } catch (error) {
        console.warn("Failed to fetch user socials:", error.message);
        return null;
    }
}

// User groups the wiki defines (for the User lookup configuration modal).
const userGroupsCache = new Map();
const USER_GROUPS_TTL_MS = 60 * 60 * 1000;

async function getWikiUserGroups(wikiConfig) {
    if (!wikiConfig?.apiEndpoint) return [];
    const cached = userGroupsCache.get(wikiConfig.apiEndpoint);
    if (cached && Date.now() < cached.expiresAt) return cached.groups;

    try {
        const params = new URLSearchParams({ action: "query", format: "json", meta: "siteinfo", siprop: "usergroups" });
        const response = await fetch(`${wikiConfig.apiEndpoint}?${params}`, {
            headers: { "User-Agent": getBotUserAgent() },
            signal: AbortSignal.timeout(5000)
        });
        if (!response.ok) return [];
        const json = await response.json();
        const groups = (json.query?.usergroups || [])
            .map(group => String(group.name || "").trim())
            // These are never displayed or offered as filter options.
            .filter(name => name && !["*", "user", "temp", "checkuser", "suppress", "no-ipinfo"].includes(name));
        userGroupsCache.set(wikiConfig.apiEndpoint, { groups, expiresAt: Date.now() + USER_GROUPS_TTL_MS });
        return groups;
    } catch (error) {
        console.warn("Failed to fetch wiki user groups:", error.message);
        return [];
    }
}

async function getUserProfile(username, wikiConfig, { excludeImplicitGroups = true, hiddenGroups = [] } = {}) {    const normalized = String(username).trim().replace(/^User\s*:\s*/i, "").replace(/^@/, "");
    if (!normalized) return null;
    const usernamePath = encodeURIComponent(normalized.replace(/\s+/g, "_"));
    const params = new URLSearchParams({ action: "query", format: "json", list: "users", ususers: normalized, usprop: "groups|implicitgroups|editcount" });
    try {
        const response = await fetch(`${wikiConfig.apiEndpoint}?${params}`, { headers: { "User-Agent": getBotUserAgent() } });
        if (!response.ok) return null;
        await assertJsonResponse(response);
        const user = (await response.json()).query?.users?.[0];
        if (!user || user.invalid !== undefined || user.userid === 0) return null;
        let avatarUrl = null;
        try {
            const profileUrl = `${wikiConfig.articlePath}User:${usernamePath}`;
        const profileResponse = await fetch(profileUrl, { headers: { "User-Agent": getBotUserAgent() } });
            if (profileResponse.ok) {
                const $profile = cheerio.load(await profileResponse.text());
                avatarUrl = $profile("img.profile-avatar-image").first().attr("src") || null;
                if (avatarUrl?.startsWith("//")) avatarUrl = `https:${avatarUrl}`;
                else if (avatarUrl?.startsWith("/")) avatarUrl = new URL(avatarUrl, wikiConfig.baseUrl).href;
            }
        } catch (err) { console.warn("Failed to fetch profile avatar:", err.message); }
        const page = await getPageData(`User:${normalized}`, wikiConfig);
        const socials = await getUserSocials(user.name || normalized, wikiConfig);
        const profileUrl = `${wikiConfig.articlePath}User:${usernamePath}`;
        const fallback = { bureaucrat: "Bureaucrat", "interface-admin": "Interface administrator", sysop: "Administrator", autoconfirmed: "Autoconfirmed", confirmed: "Confirmed", bot: "Bot" };
        const explicitGroups = Array.isArray(user.groups) ? user.groups : [];
        const implicitGroups = Array.isArray(user.implicitgroups) ? user.implicitgroups : [];
        const combinedGroups = excludeImplicitGroups
            // A group that is also implicit is still an implicit membership.
            ? explicitGroups.filter(group => !implicitGroups.includes(group))
            : [...new Set([...explicitGroups, ...implicitGroups])];
        const visibleGroups = combinedGroups.filter(group =>
            !["*", "user"].includes(group) && !hiddenGroups.includes(group)
        );
        const labels = {};
        if (visibleGroups.length) {
            try {
                const labelParams = new URLSearchParams({ action: "query", format: "json", meta: "allmessages", ammessages: visibleGroups.map(group => `group-${group}-member`).join("|"), amlang: "content" });
        const labelResponse = await fetch(`${wikiConfig.apiEndpoint}?${labelParams}`, { headers: { "User-Agent": getBotUserAgent() } });
        await assertJsonResponse(labelResponse);
        const messages = (await labelResponse.json()).query?.allmessages || [];
                Object.assign(labels, Object.fromEntries(messages.filter(message => message['*'] && !message['*'].includes("⧼")).map(message => [message.name, message['*']])));
            } catch (err) { console.warn("Failed to fetch on-wiki group labels:", err.message); }
        }
        const clean = label => String(label).replace(/\{\{\s*GENDER\s*:\s*[^|}]+\|([^{}]*)\}\}/gi, "$1").replace(/\{\{[^{}]*\}\}/g, "").trim().replace(/[-_]+/g, " ").toLowerCase();
        const groups = visibleGroups.map(group => clean(labels[`group-${group}-member`] || fallback[group] || group)).map((group, index) => index === 0 ? group.charAt(0).toUpperCase() + group.slice(1) : group);
        const contribsUsernamePath = encodeURIComponent(String(user.name || normalized).replace(/\s+/g, "_"));
        return { username: user.name || normalized, groups: [...new Set(groups)], editCount: Number.isFinite(Number(user.editcount)) ? Number(user.editcount) : null, avatarUrl, profileUrl, contribsUrl: `${wikiConfig.articlePath}Special:Contributions/${contribsUsernamePath}`, content: page?.extract || "", socials, discordUsername: socials?.["profile-discord"] || null };
    } catch (err) { console.warn("getUserProfile failed:", err.message); return null; }
}

module.exports = { getUserProfile, getUserSocials, getWikiUserGroups };
