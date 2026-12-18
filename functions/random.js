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

// a random page that belongs to a category (Special:RandomInCategory).
async function getRandomCategoryMember(categoryTitle, wikiConfig) {
    const name = String(categoryTitle || "").trim().replace(/_/g, " ").replace(/^Category:\s*/i, "");
    if (!name) return null;

    const fetchMembers = async categoryName => {
        // underscores keep titles with spaces exact.
        const title = `Category:${categoryName}`.replace(/ /g, "_");
        const params = new URLSearchParams({
            action: "query",
            format: "json",
            list: "categorymembers",
            cmtitle: title,
            cmlimit: "500",
            cmprop: "title|type"
        });
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, { headers: { "User-Agent": getBotUserAgent() } });
        if (!res.ok) return null;
        await assertJsonResponse(res);
        return ((await res.json()).query?.categorymembers || [])
            // a subcategory would just show another category page.
            .filter(member => member.type !== "subcat" && !/^Category:/i.test(member.title));
    };

    try {
        const category = await resolveCategoryName(name, wikiConfig);
        // null means several categories differ only by capitalisation, so
        // there is no safe one to pick.
        if (!category) return null;

        const members = await fetchMembers(category);
        if (!members || members.length === 0) return null;
        return members[Math.floor(Math.random() * members.length)].title;
    } catch (err) {
        console.warn("getRandomCategoryMember failed:", err.message);
        return null;
    }
}

async function findCanonicalCategory(name, wikiConfig) {
    const firstWord = name.split(/\s+/)[0];
    const params = new URLSearchParams({
        action: "query",
        format: "json",
        formatversion: "2",
        list: "allcategories",
        acprefix: firstWord,
        aclimit: "500"
    });
    const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, { headers: { "User-Agent": getBotUserAgent() } });
    if (!res.ok) return null;
    const categories = (await res.json()).query?.allcategories || [];
    const names = categories.map(category => String(category.name ?? category.category ?? category["*"] ?? ""));
    return names.find(categoryName => categoryName.toLowerCase() === name.toLowerCase()) || null;
}

// every category name on a wiki, cached: one list answers any
// Special:RandomInCategory link for a while.
const CATEGORY_LIST_CACHE = new Map();
const CATEGORY_LIST_TTL_MS = 10 * 60 * 1000;
const CATEGORY_LIST_PAGE_SIZE = "500";
// stop after this many pages so a huge wiki is not read in full.
const CATEGORY_LIST_MAX_PAGES = 5;

async function getCategoryNames(wikiConfig) {
    const key = wikiConfig.apiEndpoint || wikiConfig.baseUrl;
    const cached = CATEGORY_LIST_CACHE.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.names;
    if (cached) CATEGORY_LIST_CACHE.delete(key);

    const names = [];
    let continueParams = {};
    let complete = false;

    try {
        for (let page = 0; page < CATEGORY_LIST_MAX_PAGES; page++) {
            const params = new URLSearchParams({
                action: "query",
                format: "json",
                list: "allcategories",
                aclimit: CATEGORY_LIST_PAGE_SIZE,
                ...continueParams
            });
            const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, { headers: { "User-Agent": getBotUserAgent() } });
            if (!res.ok) return null;
            await assertJsonResponse(res);
            const json = await res.json();
            for (const category of json.query?.allcategories || []) {
                names.push(String(category.name ?? category.category ?? category["*"] ?? ""));
            }
            continueParams = json.continue;
            if (!continueParams) {
                complete = true;
                break;
            }
        }
    } catch (err) {
        console.warn("getCategoryNames failed:", err.message);
        return null;
    }

    // a partial list can't tell whether a name exists in several spellings.
    const value = complete ? names : null;
    CATEGORY_LIST_CACHE.set(key, { names: value, expiresAt: Date.now() + CATEGORY_LIST_TTL_MS });
    return value;
}

// MediaWiki ignores the case of a title's first letter, so that much of a
// match is always exact.
function sameCategoryTitle(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    return a.slice(1) === b.slice(1) && a[0].toLowerCase() === b[0].toLowerCase();
}

// the category a typed name means: any capitalisation while the name is
// unique, but only the exact spelling once categories differ by case.
async function resolveCategoryName(name, wikiConfig) {
    const names = await getCategoryNames(wikiConfig);
    if (names === null) {
        // no full list: fall back to fixing up the capitalisation from the
        // category index, then to the exact title.
        return await findCanonicalCategory(name, wikiConfig) || name;
    }

    const matches = names.filter(categoryName => categoryName.toLowerCase() === name.toLowerCase());
    if (matches.length <= 1) return matches[0] || name;

    // several categories share this name up to capitalisation: only the exact
    // spelling may be picked.
    return matches.find(categoryName => sameCategoryTitle(categoryName, name)) || null;
}

module.exports = { getRandomPage, getRandomRootPage, getRandomCategoryMember };
