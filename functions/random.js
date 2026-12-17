const { fetch, assertJsonResponse } = require("./utils.js");
const { getBotUserAgent } = require("../bot/name.js");

// redirect: true = only redirects, false = only non-redirects, null = both.
async function getRandomPage(wikiConfig, { redirect = null } = {}) {
    const params = new URLSearchParams({ action: "query", format: "json", list: "random", rnnamespace: "0", rnlimit: "1" });
    if (redirect === true) params.set("rnfilterredir", "redirects");
    else if (redirect === false) params.set("rnfilterredir", "nonredirects");

    try {
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, { headers: { "User-Agent": getBotUserAgent() } });
        if (!res.ok) return null;
        await assertJsonResponse(res);
        return (await res.json()).query?.random?.[0]?.title || null;
    } catch (err) {
        console.warn("getRandomPage failed:", err.message);
        return null;
    }
}

async function getRandomRootPage(wikiConfig) {
    const params = new URLSearchParams({ action: "query", format: "json", list: "random", rnnamespace: "0", rnlimit: "10" });

    try {
        for (let attempt = 0; attempt < 3; attempt++) {
            const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, { headers: { "User-Agent": getBotUserAgent() } });
            if (!res.ok) return null;
            await assertJsonResponse(res);

            const rootPage = (await res.json()).query?.random?.find(page => !page.title.includes("/"));
            if (rootPage) return rootPage.title;
        }
    } catch (err) {
        console.warn("getRandomRootPage failed:", err.message);
    }

    return null;
}

// A random page that belongs to a category (Special:RandomInCategory).
async function getRandomCategoryMember(categoryTitle, wikiConfig) {
    const title = /^Category:/i.test(categoryTitle) ? categoryTitle : `Category:${categoryTitle}`;
    const params = new URLSearchParams({
        action: "query",
        format: "json",
        list: "categorymembers",
        cmtitle: title,
        cmlimit: "500",
        cmprop: "title|type"
    });

    try {
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, { headers: { "User-Agent": getBotUserAgent() } });
        if (!res.ok) return null;
        await assertJsonResponse(res);

        const members = ((await res.json()).query?.categorymembers || [])
            // A subcategory would just show another category page.
            .filter(member => member.type !== "subcat" && !/^Category:/i.test(member.title));
        if (members.length === 0) return null;
        return members[Math.floor(Math.random() * members.length)].title;
    } catch (err) {
        console.warn("getRandomCategoryMember failed:", err.message);
        return null;
    }
}

module.exports = { getRandomPage, getRandomRootPage, getRandomCategoryMember };
