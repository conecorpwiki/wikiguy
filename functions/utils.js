let fetchInstance;
/**
 * Lazy-loading node-fetch wrapper.
 * Requires Node.js >= 17.3.0 for AbortSignal.timeout support in callers.
 */
async function retry(operation, label, attempts = 3) {
    let lastError;

    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            console.log(`${label} (${attempt}/${attempts})`);
            return await operation();
        } catch (err) {
            lastError = err;
            if (attempt === attempts) break;

            console.warn(`${label} failed on attempt ${attempt}/${attempts}: ${err.message}`);
        }
    }

    console.error(`${label} failed after ${attempts} attempts:`, lastError?.message || lastError);
    throw lastError;
}

const fetch = async (...args) => {
    if (!fetchInstance) {
        const module = await import("node-fetch");
        fetchInstance = module.default;
    }

    let [urlOrRequest, options = {}] = args;
    const hasExplicitSignal = Boolean(options.signal);

    return retry(async () => {
        const requestOptions = { ...options };

        // add a fresh timeout for each attempt so one timeout does not cancel all retries.
        if (AbortSignal.timeout && !hasExplicitSignal) {
            requestOptions.signal = AbortSignal.timeout(10000);
        }

        const response = await fetchInstance(urlOrRequest, requestOptions);

        if (response.status >= 500 || response.status === 429) {
            throw new Error(`HTTP ${response.status}`);
        }

        return response;
    }, `fetch ${typeof urlOrRequest === "string" ? urlOrRequest : "request"}`);
};

/**
 * Truncates a markdown string to a certain number of paragraphs.
 * Paragraphs are assumed to be separated by double newlines (\n\n).
 * @param {string} text - The markdown text to truncate.
 * @param {number} maxParagraphs - Maximum number of paragraphs to keep.
 * @returns {string} - The truncated text.
 */
function truncateToParagraphs(text, maxParagraphs = 2, maxCharacters = null) {
    if (!text) return "";
    const paragraphs = text.split(/\n\n+/).filter(p => p.trim().length > 0);

    const ellipsis = (value) => value.replace(/\.\s*$/, '') + '...';
    let result = paragraphs.length <= maxParagraphs
        ? text
        : ellipsis(paragraphs.slice(0, maxParagraphs).join('\n\n'));

    if (maxCharacters && result.length > maxCharacters) {
        result = result.slice(0, Math.max(0, maxCharacters - 3)).replace(/\s+$/, '') + '...';
    }

    // Preserve the original Discord message limit for general page content.
    if (result.length > 2000) {
        let truncated = "";
        for (const para of paragraphs) {
            const testResult = truncated ? truncated + '\n\n' + para : para;
            if (testResult.length + 3 > 2000) break;
            truncated = testResult;
        }
        result = ellipsis(truncated);

        if (result.length > 2000) {
            result = result.substring(0, 1997) + '...';
        }
    }

    return result;
}

/**
 * Fail loudly with the real HTTP status when a MediaWiki API responds with a
 * Cloudflare challenge/block page instead of JSON, before attempting to parse it.
 */
async function assertJsonResponse(res) {
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && /json/i.test(contentType)) return;

    // We only reach here when we are about to throw, so consume the body directly.
    // (res.clone() can stall on large challenge pages because the original body
    // is never read.)
    const body = await res.text().catch(() => '');
    const meta = [
        `HTTP ${res.status} ${res.statusText}`,
        `content-type=${contentType || '(none)'}`,
        `cf-ray=${res.headers.get('cf-ray') || '-'}`,
        `cf-mitigated=${res.headers.get('cf-mitigated') || '-'}`,
        `url=${res.url || '(unknown)'}`
    ].join('; ');
    console.warn('API returned a non-JSON response:', meta, 'body:', JSON.stringify(body.slice(0, 200)));
    throw new Error(`API returned a non-JSON response (${meta})`);
}

module.exports = { fetch, retry, truncateToParagraphs, assertJsonResponse };
