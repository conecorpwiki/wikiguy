const { fetch, truncateToParagraphs: truncateContentToParagraphs, assertJsonResponse } = require("./utils.js");  
const { PAGE_CACHE_MS, WIKIS } = require("../config.js");
const { getBotName, getBotUserAgent } = require("../bot/name.js");
const cheerio = require('cheerio');

// mediawiki serves Special:Badtitle when a requested title is invalid. it is
// never a real page the bot should embed, even though the API reports it as
// an existing page (often as the target of a redirect).
function isBadTitle(title) {
    return String(title ?? '').trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ') === 'special:badtitle';
}

// --- caching ---
const CANONICAL_CACHE = new Map();
const PAGE_DATA_CACHE = new Map();
const INTERWIKI_CACHE = new Map();
const MAX_CACHE_SIZE = 500;
const CACHE_MS = PAGE_CACHE_MS;

function getCachedValue(map, key) {
    const entry = map.get(key);
    if (!entry) return undefined;

    if (Date.now() >= entry.expiresAt) {
        map.delete(key);
        return undefined;
    }

    return entry.value;
}

function setCachedValue(map, key, value) {
    map.set(key, { value, expiresAt: Date.now() + CACHE_MS });
    pruneCache(map);
}

function pruneCache(map) {
    while (map.size > MAX_CACHE_SIZE) {
        const firstKey = map.keys().next().value;
        map.delete(firstKey);
    }
}

// --- utilities ---
function getFullSizeImageUrl(url) {
    if (!url || !url.includes('/thumb/')) return url;
    try {
        const urlObj = new URL(url);
        if (urlObj.pathname.includes('/thumb/')) {
            // remove /thumb/ from pathname
            urlObj.pathname = urlObj.pathname.replace(/\/thumb\//, '/');
            // remove the last segment (thumbnail size part)
            const pathParts = urlObj.pathname.split('/');
            pathParts.pop();
            urlObj.pathname = pathParts.join('/');
            return urlObj.href;
        }
    } catch (e) {
        // fallback for weird URLs
        let newUrl = url.replace(/\/thumb\//, '/');
        const lastSlash = newUrl.lastIndexOf('/');
        if (lastSlash !== -1) {
            newUrl = newUrl.substring(0, lastSlash);
        }
        return newUrl;
    }
    return url;
}

// discord media galleries can't render SVGs. mediawiki rasterizes them on
// request, so an SVG URL is swapped for a PNG thumbnail of the same file.
function getGalleryImageUrl(url, width = 800) {
    if (!url) return url;

    let urlObj;
    try {
        urlObj = new URL(url);
    } catch {
        return url;
    }

    // expected shape: <base>/<x>/<xy>/<file>.svg
    const parts = urlObj.pathname.split('/');
    const filename = parts.pop();
    if (!/\.svg$/i.test(filename || '') || parts.length < 2) return url;

    const hash2 = parts.pop();
    const hash1 = parts.pop();
    // unhashed upload paths (e.g. /images/Logo.svg) have no hash directories.
    if (hash1.length !== 1 || hash2.length !== 2 || !hash2.startsWith(hash1)) return url;
    urlObj.pathname = [...parts, 'thumb', hash1, hash2, filename, `${width}px-${filename}.png`].join('/');
    return urlObj.href;
}

function linkIntroductionPageName(content, pageTitle, wikiConfig) {
    if (!content || !pageTitle || !wikiConfig) return content;

    const firstParagraphEnd = content.search(/\n\s*\n/);
    const firstParagraph = firstParagraphEnd === -1 ? content : content.slice(0, firstParagraphEnd);
    const boldMatch = firstParagraph.match(/(?<!\[)\*\*([^*\n]+)\*\*/);
    if (!boldMatch) return content;

    const pageName = String(pageTitle).split("#")[0].replace(/_/g, " ").trim();
    if (!pageName || !boldMatch[1].toLowerCase().includes(pageName.toLowerCase())) return content;

    const pageOnly = String(pageTitle).split("#")[0];
    const parts = pageOnly.split(":").map(part => encodeURIComponent(part.replace(/ /g, "_")));
    const url = `<${wikiConfig.articlePath}${parts.join(":")}>`;
    const linked = `[**${boldMatch[1]}**](${url})`;
    const start = boldMatch.index;
    const end = start + boldMatch[0].length;
    return firstParagraph.slice(0, start) + linked + firstParagraph.slice(end) + content.slice(firstParagraph.length);
}

function cleanSectionName(sectionName) {
    return cheerio.load(`<span>${sectionName || ""}</span>`).text()
        .replace(/\s+/g, " ")
        .trim();
}

function normalizeSectionName(sectionName) {
    return cleanSectionName(sectionName).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function levenshteinDistance(left, right) {
    const previous = Array.from({ length: right.length + 1 }, (_, index) => index);

    for (let row = 1; row <= left.length; row++) {
        let diagonal = previous[0];
        previous[0] = row;

        for (let column = 1; column <= right.length; column++) {
            const above = previous[column];
            previous[column] = left[row - 1] === right[column - 1]
                ? diagonal
                : Math.min(diagonal, previous[column - 1], above) + 1;
            diagonal = above;
        }
    }

    return previous[right.length];
}

function htmlToMarkdown(html, baseUrl, $existing = null) {
    if (!html && !$existing) return "";
    const $ = $existing || cheerio.load(html);

    if (!html && $existing) {
        // if we're using an existing cheerio instance, we should work with it as is.
    }

    // remove unwanted elements
    $('.toc, #toc, .mw-table-of-contents').remove();
    $('.tabber').each((_, tabber) => {
        const $tabber = $(tabber);
        const title = cleanSectionName($tabber.find('.tabber__header--title').first().text());
        if (title) $tabber.prepend(`<h2>${title}</h2>`);
    });
    $('.tabbernav, .tabber__header, .tabber__tabs, .tabber__indicator').remove();
    $('.tabbertab[title]').each((_, tab) => {
        const $tab = $(tab);
        const title = cleanSectionName($tab.attr('title'));
        if (title) $tab.prepend(`<h2>${title}</h2>`);
    });
    $('style, script, .thumb, figure, table, .mw-editsection, sup.reference, .noprint, .nomobile, .error, input, .ext-floatingui-content, .infobox, .portable-infobox, table[class*="infobox"], ol.references, .mw-collapsed, .template-navplate').remove();

    function convertNode(node) {
        if (node.type === 'text') {
            return node.data;
        }

        const $node = $(node);
        let childrenContent = '';
        if (node.children) {
            node.children.forEach((child) => {
                childrenContent += convertNode(child);
            });
        }

        switch (node.name) {
            case 'b':
            case 'strong':
                return childrenContent.trim() ? `**${childrenContent.trim()}**` : '';
            case 'i':
            case 'em':
                return childrenContent.trim() ? `*${childrenContent.trim()}*` : '';
            case 'a':
                let href = $node.attr('href');
                if (href) {
                    if (href.startsWith('/')) {
                        href = new URL(href, baseUrl).href;
                    } else if (!href.startsWith('http')) {
                        try { href = new URL(href, baseUrl).href; } catch (e) {}
                    }
                    const text = childrenContent.trim().replace(/\[/g, '\\[').replace(/\]/g, '\\]');
                    return text ? `[${text}](<${href}>)` : '';
                }
                return childrenContent;
            case 'br':
                return '\n';
            case 'p':
            case 'div':
                return `${childrenContent}\n\n`;
            case 'ul':
            case 'ol':
                return `${childrenContent}\n`;
            case 'li': {
                const isOrdered = node.parent && node.parent.name === 'ol';
                const prefix = isOrdered
                    ? `${Array.from(node.parent.children).filter(c => c.name === 'li').indexOf(node) + 1}. `
                    : '* ';
                return `${prefix}${childrenContent.trim()}\n`;
            }
            case 'h1':
            case 'h2':
                return childrenContent.trim() ? `## ${childrenContent.trim()}\n` : '';
            case 'h3':
            case 'h4':
            case 'h5':
            case 'h6':
                return childrenContent.trim() ? `### ${childrenContent.trim()}\n` : '';
            default:
                return childrenContent;
        }
    }

    let text = '';
    const root = $('.mw-parser-output').length ? $('.mw-parser-output') : $.root();
    root.contents().each((i, node) => {
        text += convertNode(node);
    });

    // fix formatting: collapse multiple spaces and handle newlines
    text = text.replace(/[ \t]+/g, ' '); // collapse spaces/tabs
    text = text.replace(/\n\s*\n/g, '\n\n'); // max two newlines
    text = text.replace(/ +/g, ' '); // one more pass for space cleanup after newline adjustments

    return text.trim();
}

// --- wiki api functions ---

async function findCanonicalTitle(input, wikiConfig) {
    if (!input) return null;
    const raw = String(input).trim();
    // scope caches to the actual source, not a guild-editable alias/prefix.
    const wikiKey = wikiConfig.apiEndpoint || wikiConfig.baseUrl;
    const cacheKey = `${wikiKey}:${raw.toLowerCase()}`;

    const cachedCanonical = getCachedValue(CANONICAL_CACHE, cacheKey);
    if (cachedCanonical !== undefined) return cachedCanonical;

    try {
        // direct lookup
        const directParams = new URLSearchParams({
            action: "query",
            format: "json",
            titles: raw,
            redirects: "1",
            indexpageids: "1"
        });

        const res = await fetch(`${wikiConfig.apiEndpoint}?${directParams.toString()}`, { 
            headers: { "User-Agent": getBotUserAgent() }
        });
        await assertJsonResponse(res);
        const json = await res.json();
        const pageId = json.query?.pageids?.[0];
        const page = json.query?.pages?.[pageId];

        // if found directly or through redirect return the canonical title
        if (page && page.missing === undefined) {
            const canonical = page.title;
            if (isBadTitle(canonical)) return null;
            setCachedValue(CANONICAL_CACHE, cacheKey, canonical);
            return canonical;
        }

        // use case insensitive search
        const searchParams = new URLSearchParams({
            action: "query",
            list: "search",
            srsearch: `intitle:${raw}`,
            srlimit: "1",
            format: "json"
        });

        const searchRes = await fetch(`${wikiConfig.apiEndpoint}?${searchParams.toString()}`, {
            headers: { "User-Agent": getBotUserAgent() }
        });
        await assertJsonResponse(searchRes);
        const searchJson = await searchRes.json();
        const topResult = searchJson.query?.search?.[0];

        // return the title of the top search result if it exists
        if (topResult) {
            const canonical = topResult.title;
            if (isBadTitle(canonical)) return null;
            setCachedValue(CANONICAL_CACHE, cacheKey, canonical);
            return canonical;
        }
    } catch (err) {
        console.warn("findCanonicalTitle lookup failed:", err?.message || err);
    }

    return null;
}

// direct URL for a File: page (used for the WikiSEO page image).
async function getFileUrl(fileTitle, wikiConfig) {
    try {
        const params = new URLSearchParams({
            action: "query",
            format: "json",
            titles: fileTitle,
            prop: "imageinfo",
            iiprop: "url"
        });
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params}`, {
            headers: { "User-Agent": getBotUserAgent() }
        });
        if (!res.ok) return null;
        const page = Object.values((await res.json()).query?.pages || {})[0];
        let url = page?.imageinfo?.[0]?.url || null;
        if (url && url.startsWith("//")) url = `https:${url}`;
        return url;
    } catch (error) {
        console.warn("getFileUrl failed:", error.message);
        return null;
    }
}

async function getPageData(input, wikiConfig, { allowSearch = true } = {}) {
    if (!input) return null;
    const raw = String(input).trim();
    // scope caches to the actual source, not a guild-editable alias/prefix.
    const wikiKey = wikiConfig.apiEndpoint || wikiConfig.baseUrl;
    const cacheKey = `${wikiKey}:${raw.toLowerCase()}`;

    // 1. check cache
    const cachedCanonical = getCachedValue(CANONICAL_CACHE, cacheKey);
    if (cachedCanonical !== undefined) {
        if (isBadTitle(cachedCanonical)) return null;
        const canonical = cachedCanonical;
        const pageCacheKey = `${wikiKey}:${canonical}`;
        const cachedPageData = getCachedValue(PAGE_DATA_CACHE, pageCacheKey);
        if (cachedPageData !== undefined) {
            return { canonical, ...cachedPageData };
        }
    }

    try {
        // 2. try combined query
        const params = new URLSearchParams({
            action: "query",
            format: "json",
            titles: raw,
            prop: "extracts|pageimages|pageprops",
            exintro: "1",
            pithumbsize: "512",
            redirects: "1",
            indexpageids: "1"
        });

        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
            headers: { "User-Agent": getBotUserAgent() }
        });
        await assertJsonResponse(res);
        const json = await res.json();

        let pageId = json.query?.pageids?.[0];
        let page = json.query?.pages?.[pageId];

        // 3. if missing, try intitle search
        if (!page || page.missing !== undefined) {
            if (!allowSearch) return null;
            const canonical = await findCanonicalTitle(raw, wikiConfig);
            if (canonical && canonical !== raw) {
                return await getPageData(canonical, wikiConfig);
            }
            return null;
        }

        // 4. extract data
        const canonical = page.title;
        if (isBadTitle(canonical)) return null;

        // WikiSEO description / image take precedence over the normal extract.
        const pageProps = page.pageprops || {};
        const seoDescription = typeof pageProps.description === "string" ? pageProps.description.trim() : "";
        // A lone "." is a placeholder, not a real description.
        const usableSeoDescription = seoDescription && seoDescription !== "." ? seoDescription : "";
        // page_image_free first, then the generic page image.
        const seoImageName = String(pageProps.page_image_free || pageProps.image || "").trim();

        const extract = usableSeoDescription || (page.extract ? htmlToMarkdown(page.extract, wikiConfig.baseUrl) : null);

        let fullImageUrl = getFullSizeImageUrl(page.thumbnail?.source || null);
        if (seoImageName) {
            const seoImageUrl = /^https?:\/\//i.test(seoImageName)
                ? seoImageName
                : await getFileUrl(/^File:/i.test(seoImageName) ? seoImageName : `File:${seoImageName}`, wikiConfig);
            if (seoImageUrl) fullImageUrl = seoImageUrl;
        }
        const convertedImageUrl = getGalleryImageUrl(fullImageUrl);
        const couldConvert = convertedImageUrl !== fullImageUrl;
        // SVGs can't be shown in a discord embed: keep the wiki's PNG thumbnail
        // as the fallback, and hand the original SVG to callers that can
        // rasterize it themselves.
        const isSvg = /\.svg($|[?/])/i.test(String(fullImageUrl || ""));
        const imageUrl = couldConvert
            ? convertedImageUrl
            : (isSvg && page.thumbnail?.source ? page.thumbnail.source : fullImageUrl);
        const imageSvgUrl = couldConvert ? fullImageUrl : null;

        const data = { extract, imageUrl, imageSvgUrl };

        // 5. update cache
        setCachedValue(CANONICAL_CACHE, cacheKey, canonical);

        setCachedValue(PAGE_DATA_CACHE, `${wikiKey}:${canonical}`, data);

        return { canonical, ...data };

    } catch (err) {
        console.warn("getPageData failed:", err.message);
        return null;
    }
}

function getInterwikiPrefix(input) {
    const match = String(input || '').trim().match(/^([A-Za-z][A-Za-z0-9_-]*):(.+)$/s);
    if (!match) return null;
    return { prefix: match[1], pageName: match[2].trim() };
}

async function getInterwikiEntries(sourceWikiConfig, prefix) {
    const sourceKey = sourceWikiConfig.prefix || sourceWikiConfig.baseUrl;
    const cacheKey = `${sourceKey}:${prefix.toLowerCase()}`;
    const cached = getCachedValue(INTERWIKI_CACHE, cacheKey);
    if (cached !== undefined) return cached;

    const entries = [];
    const addEntry = entry => {
        if (!entry?.url || !String(entry.url).includes('$1')) return;
        if (!entries.some(existing => existing.url === entry.url)) entries.push(entry);
    };

    try {
        const params = new URLSearchParams({
            action: 'query',
            meta: 'siteinfo',
            siprop: 'interwikimap',
            format: 'json'
        });
        const res = await fetch(`${sourceWikiConfig.apiEndpoint}?${params.toString()}`, {
            headers: { 'User-Agent': getBotUserAgent() }
        });
        await assertJsonResponse(res);
        const json = await res.json();
        for (const entry of json.query?.interwikemap || []) {
            if (String(entry.prefix || '').toLowerCase() === prefix.toLowerCase()) addEntry(entry);
        }
    } catch (err) {
        console.warn('interwiki api lookup failed:', err?.message || err);
    }

    try {
        const res = await fetch(`${sourceWikiConfig.baseUrl}/Special:Interwiki`, {
            headers: { 'User-Agent': getBotUserAgent() }
        });
        const $ = cheerio.load(await res.text());
        $('.mw-interwikitable-row').each((_, row) => {
            const cells = $(row).find('td');
            const rowPrefix = cells.eq(0).text().trim();
            const rowUrl = cells.filter('.mw-interwikitable-url').first().text().trim();
            if (rowPrefix.toLowerCase() === prefix.toLowerCase()) {
                addEntry({ prefix: rowPrefix, url: rowUrl });
            }
        });
    } catch (err) {
        console.warn('special interwiki lookup failed:', err?.message || err);
    }

    setCachedValue(INTERWIKI_CACHE, cacheKey, entries);
    return entries;
}

function selectInterwikiEntry(entries, pageName) {
    if (entries.length <= 1) return entries[0] || null;

    const pagePartCount = pageName.split(':').length;
    const matchingEntries = entries.filter(entry => {
        const placeholders = new Set(String(entry.url).match(/\$(\d+)/g) || []);
        return placeholders.size === pagePartCount;
    });
    return matchingEntries[0] || entries[0];
}

function expandInterwikiTemplate(template, pageName) {
    const pageParts = pageName.split(':');
    const placeholders = [...String(template).matchAll(/\$(\d+)/g)].map(match => Number(match[1]));
    const maxPlaceholder = Math.max(...placeholders, 1);
    const values = new Map();

    for (let index = 1; index <= maxPlaceholder; index++) {
        const value = pageParts[pageParts.length - index] || '';
        values.set(index, value.replace(/ /g, '_'));
    }

    return String(template).replace(/\$(\d+)/g, (_, index) => {
        const value = values.get(Number(index)) || '';
        return Number(index) === 1 ? '$1' : encodeURIComponent(value);
    });
}

async function resolveInterwikiPage(input, sourceWikiConfig, depth = 0) {
    const parsed = getInterwikiPrefix(input);
    if (!parsed || !sourceWikiConfig) return null;
    if (depth > 3) return null;

    const hashIndex = parsed.pageName.indexOf('#');
    const targetPageName = hashIndex === -1 ? parsed.pageName : parsed.pageName.slice(0, hashIndex).trim();
    const fragment = hashIndex === -1 ? '' : parsed.pageName.slice(hashIndex + 1).trim();
    if (!targetPageName) return null;

    const sourceConfigs = [
        sourceWikiConfig,
        ...Object.values(WIKIS).filter(wiki => wiki !== sourceWikiConfig)
    ];
    let interwiki = null;

    for (const candidateWiki of sourceConfigs) {
        const entries = await getInterwikiEntries(candidateWiki, parsed.prefix);
        const candidateInterwiki = selectInterwikiEntry(entries, targetPageName);
        if (candidateInterwiki) {
            interwiki = candidateInterwiki;
            break;
        }
    }

    if (!interwiki) return null;

    const articleTemplate = interwiki.url || interwiki.iw_url;
    if (!articleTemplate) return null;

    const expandedTemplate = expandInterwikiTemplate(articleTemplate, targetPageName);
    const articlePath = expandedTemplate.slice(0, expandedTemplate.indexOf('$1'));
    const templateParts = targetPageName.split(':');
    const placeholderCount = new Set(articleTemplate.match(/\$(\d+)/g) || []).size;
    const resolvedPageName = placeholderCount > 1 ? templateParts.at(-1) : targetPageName;
    if (isBadTitle(resolvedPageName)) return null;
    let targetBaseUrl;
    try {
        targetBaseUrl = new URL(articlePath).origin;
    } catch {
        return null;
    }

    const apiEndpoint = interwiki.api || interwiki.iw_api || `${targetBaseUrl}/w/api.php`;
    const targetWikiConfig = {
        name: interwiki.name || interwiki.sitename || interwiki.prefix || parsed.prefix,
        baseUrl: targetBaseUrl,
        apiEndpoint,
        articlePath,
        prefix: interwiki.prefix || parsed.prefix,
        emoji: null
    };

    // resolve nested interwiki links
    // the first prefix can point at a wiki whose own interwiki map contains the next prefix.
    const nestedPage = getInterwikiPrefix(resolvedPageName);
    if (nestedPage && placeholderCount === 1) {
        const resolvedNestedPage = await resolveInterwikiPage(resolvedPageName, targetWikiConfig, depth + 1);
        if (resolvedNestedPage) {
            return {
                wikiConfig: resolvedNestedPage.wikiConfig,
                pageName: `${resolvedNestedPage.pageName}${fragment ? `#${fragment}` : ''}`
            };
        }
    }

    // special pages do not appear in the regular page query.
    if (/^Special:/i.test(resolvedPageName)) {
        return {
            wikiConfig: targetWikiConfig,
            pageName: `${resolvedPageName}${fragment ? `#${fragment}` : ''}`
        };
    }

    // the interwiki map only describes a destination. confirm the actual page
    // exists there before treating the link as embeddable.
    const pageData = await getPageData(resolvedPageName, targetWikiConfig, { allowSearch: false });
    if (!pageData) return null;

    return {
        wikiConfig: targetWikiConfig,
        pageName: `${pageData.canonical}${fragment ? `#${fragment}` : ''}`
    };
}

async function getSectionChoices(pageTitle, prefix, wikiConfig) {
    if (!pageTitle || !wikiConfig) return [];
    const canonical = await findCanonicalTitle(pageTitle, wikiConfig) || pageTitle;
    const params = new URLSearchParams({ action: "parse", format: "json", prop: "sections", page: canonical });
    try {
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params}`, { headers: { "User-Agent": getBotUserAgent() } });
        await assertJsonResponse(res);
        const sections = (await res.json()).parse?.sections || [];
        const search = String(prefix || "").toLowerCase();
        return sections
            .map(section => {
                const name = section.line.replace(/<[^>]*>?/gm, "");
                return { name, value: name };
            })
            .filter(choice => choice.name.toLowerCase().includes(search))
            .slice(0, 25);
    } catch (err) {
        console.warn("getSectionChoices failed:", err.message);
        return [];
    }
}

async function getWikiContent(pageTitle, wikiConfig) {
    const params = new URLSearchParams({
        action: "parse",
        page: pageTitle,
        format: "json",
        prop: "text",
    });

    try {
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
            headers: {
                "User-Agent": getBotUserAgent(),
                "Origin": wikiConfig.baseUrl,
            },
        });

        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
        await assertJsonResponse(res);
        const json = await res.json();

        if (json?.parse?.text?.["*"]) {
            return htmlToMarkdown(json.parse.text["*"], wikiConfig.baseUrl);
        }
        return null;
    } catch (err) {
        console.error(`Failed to fetch content for "${pageTitle}":`, err.message);
        return null;
    }
}

async function getSectionIndex(pageTitle, sectionName, wikiConfig) {
    const canonical = await findCanonicalTitle(pageTitle, wikiConfig) || pageTitle;
    const params = new URLSearchParams({
        action: "parse",
        format: "json",
        prop: "sections",
        page: canonical
    });

    try {
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params}`, {
            headers: { "User-Agent": getBotUserAgent() }
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
        await assertJsonResponse(res);
        const json = await res.json();

        const sections = json.parse?.sections || [];
        if (!sections.length) return null;

        const requested = normalizeSectionName(sectionName);
        if (!requested) return null;

        const sectionData = sections.map(section => ({
            section,
            name: cleanSectionName(section.line),
            normalized: normalizeSectionName(section.line)
        }));

        const exactMatch = sectionData.find(item => item.normalized === requested);
        let match = exactMatch;

        if (!match) {
            const closest = sectionData
                .map(item => {
                    const distance = levenshteinDistance(requested, item.normalized);
                    const similarity = 1 - distance / Math.max(requested.length, item.normalized.length, 1);
                    const related = item.normalized.includes(requested) || requested.includes(item.normalized);
                    return { ...item, score: related ? Math.max(similarity, 0.75) : similarity };
                })
                .sort((left, right) => right.score - left.score)[0];

            // avoid returning an unrelated section for a completely invalid fragment.
            if (closest && closest.score >= 0.45) match = closest;
        }

        if (!match) return null;

        return {
            index: match.section.index,
            line: match.name
        };
    } catch (err) {
        console.error(`Failed to fetch section index for "${sectionName}" in "${pageTitle}":`, err.message);
        return null;
    }
}

async function getSectionContent(pageTitle, sectionName, wikiConfig) {
    const sectionInfo = await getSectionIndex(pageTitle, sectionName, wikiConfig);
    if (!sectionInfo) {
        console.warn(`Section "${sectionName}" not found in "${pageTitle}"`);
        return null;
    }

    const params = new URLSearchParams({
        action: "parse",
        format: "json",
        prop: "text",
        page: pageTitle,
        section: sectionInfo.index
    });

    try {
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params}`, {
            headers: { "User-Agent": getBotUserAgent() }
        });
        await assertJsonResponse(res);
        const json = await res.json();

        const html = json.parse?.text?.["*"];
        if (!html) return null;

        const $ = cheerio.load(html);
        const galleryItems = [];

        // the section parse includes subsections. keep only this section's own
        // content: cut at the first heading after the section's own heading.
        const root = $('.mw-parser-output').length ? $('.mw-parser-output') : $.root();
        const children = root.children().toArray();
        // newer mediawiki wraps headings in <div class="mw-heading mw-headingN">.
        const isHeading = element =>
            /^h[1-6]$/i.test(element.tagName || "") ||
            /(^|\s)mw-heading(\s|$)/.test(element.attribs?.class || "");
        let headings = 0;
        for (let i = 0; i < children.length; i++) {
            if (!isHeading(children[i])) continue;
            headings++;
            if (headings === 2) {
                for (const element of children.slice(i)) $(element).remove();
                break;
            }
        }
        // the section name is already shown elsewhere (links/title).
        const ownHeading = $("h1, h2, h3, h4, h5, h6").first();
        const headingWrapper = ownHeading.closest(".mw-heading");
        if (headingWrapper.length) headingWrapper.remove();
        else ownHeading.remove();

        $('ul.gallery .gallerybox').each((i, el) => {
            const $el = $(el);
            const img = $el.find('img').first();
            const video = $el.find('video').first();
            let src = img.attr('src') || video.attr('src') || video.find('source').first().attr('src');

            if (src) {
                if (src.startsWith('//')) src = 'https:' + src;
                else if (src.startsWith('/')) src = new URL(src, wikiConfig.baseUrl).href;

                // transform to full-size URL
                src = getFullSizeImageUrl(src);
                // SVGs can't be shown in a discord media gallery; use a PNG.
                src = getGalleryImageUrl(src);

                const caption = $el.find('.gallerytext').text().trim();
                galleryItems.push({ url: src, caption });
            }
        });

        // remove gallery from html to avoid duplicating captions in content
        if (galleryItems.length > 0) {
            $('ul.gallery').remove();
        }
        
        return {
            content: htmlToMarkdown(null, wikiConfig.baseUrl, $),
            displayTitle: sectionInfo.line,
            sectionName: sectionInfo.line,
            gallery: galleryItems.length > 0 ? galleryItems : null
        };
    } catch (err) {
        console.error(`Failed to fetch section content for "${pageTitle}#${sectionName}":`, err.message);
        return null;
    }
}

async function getLeadSection(pageTitle, wikiConfig) {
    const params = new URLSearchParams({
        action: "query",
        prop: "extracts",
        exintro: "1",
        redirects: "1",
        titles: pageTitle,
        format: "json"
    });

    try {
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
            headers: { "User-Agent": getBotUserAgent() }
        });
        await assertJsonResponse(res);
        const json = await res.json();
        const pages = json.query?.pages;
        if (!pages) return null;
        const page = Object.values(pages)[0];
        const html = page?.extract;
        if (!html) return null;
        return htmlToMarkdown(html, wikiConfig.baseUrl);
    } catch (err) {
        console.error(`Failed to fetch lead section for "${pageTitle}":`, err.message);
        return null;
    }
}

async function parseWikiLinks(text, wikiConfig) {
    const regex = /\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g;
    const matches = [];
    let match;

    while ((match = regex.exec(text)) !== null) {
        matches.push({
            fullMatch: match[0],
            index: match.index,
            length: match[0].length,
            page: match[1].trim(),
            label: match[2] ? match[2].trim() : null
        });
    }

    const processed = await Promise.all(matches.map(async m => {
        const display = m.label || m.page;
        // [[:Page]] links to the main namespace page, escaping the default
        // behavior for e.g. files and categories.
        const targetPage = m.page.startsWith(":") ? m.page.slice(1).trim() : m.page;
        if (isBadTitle(targetPage)) {
            return { index: m.index, length: m.length, replacement: m.fullMatch };
        }
        const canonical = await findCanonicalTitle(targetPage, wikiConfig) || targetPage;

        let pageOnly = canonical;
        let fragment = null;
        if (canonical.includes("#")) {
            [pageOnly, fragment] = canonical.split("#");
            fragment = fragment.trim();
        }

        const parts = pageOnly.split(':').map(seg => encodeURIComponent(seg.replace(/ /g, "_")));
        const anchor = fragment ? `#${encodeURIComponent(fragment.replace(/ /g, "_"))}` : '';
        const url = `<${wikiConfig.articlePath}${parts.join(':')}${anchor}>`;

        return { index: m.index, length: m.length, replacement: `[**${display}**](${url})` };
    }));

    let res = text;
    processed.sort((a,b)=> b.index - a.index);
    for (const { index, length, replacement } of processed) {
        res = res.slice(0, index) + replacement + res.slice(index + length);
    }
    return res;
}

async function parseTemplates(text, wikiConfig) {
    const regex = /\{\{([^{}|]+)(?:\|([^{}]*))?\}\}/g;
    const matches = [];
    let match;

    while ((match = regex.exec(text)) !== null) {
        matches.push({
            fullMatch: match[0],
            templateName: match[1].trim(),
            param: match[2]?.trim(),
            index: match.index, 
            length: match[0].length,
        });
    }

    const processedMatches = await Promise.all(matches.map(async (m) => {
        const { fullMatch, templateName, param, index, length } = m;
        let replacement = fullMatch;

        // template embeds default to the Template: namespace. {{:this}} means
        // the main namespace page and {{:Help:this}} means Help:this, matching
        // wikitext transclusion rules.
        let pageTitle = templateName.trim();
        if (pageTitle.startsWith(":")) {
            pageTitle = pageTitle.slice(1).trim();
        } else if (!pageTitle.includes(":")) {
            pageTitle = `Template:${pageTitle}`;
        }

        const canonical = await findCanonicalTitle(pageTitle, wikiConfig);
        if (!canonical) {
            return { index, length, replacement: "I don't know." };
        }

        let pageOnly = canonical;
        let fragment = null;
        if (canonical.includes("#")) {
            [pageOnly, fragment] = canonical.split("#");
            fragment = fragment.trim();
        }

        let wikiText = null;
        let resolvedFragment = fragment;
        try {
            if (fragment) {
                wikiText = await getSectionContent(pageOnly, fragment, wikiConfig);
                if (wikiText?.sectionName) resolvedFragment = wikiText.sectionName;
            } else {
                wikiText = await getLeadSection(pageOnly, wikiConfig);
            }
        } catch (err) {
            wikiText = null;
        }

        const actualText = (wikiText && typeof wikiText === 'object') ? wikiText.content : wikiText;

        if (actualText) {
            const parts = pageOnly.split(':').map(seg => encodeURIComponent(seg.replace(/ /g, "_")));
            const anchor = resolvedFragment ? `#${encodeURIComponent(resolvedFragment.replace(/ /g, "_"))}` : '';
            const link = `<${wikiConfig.articlePath}${parts.join(':')}${anchor}>`;

            replacement = `**${pageTitle}** → ${truncateContentToParagraphs(actualText)}\n${link}`;
        } else {
            replacement = "I don't know.";
        }

        return { index, length, replacement };
    }));

    let result = text;
    processedMatches.sort((a, b) => b.index - a.index);
    for (const { index, length, replacement } of processedMatches) {
        result = result.slice(0, index) + replacement + result.slice(index + length);
    }

    return result;
}

module.exports = { 
    findCanonicalTitle, 
    getPageData,
    getWikiContent, 
    getSectionContent, 
    getLeadSection, 
    getSectionChoices,
    parseWikiLinks, 
    parseTemplates,
    getFullSizeImageUrl,
    linkIntroductionPageName,
    resolveInterwikiPage
};


