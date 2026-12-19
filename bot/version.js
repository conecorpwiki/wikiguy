const { execSync } = require("child_process");

const REPOSITORY_URL = "https://github.com/conecorpwiki/wikiguy";

let cached = null;

// commit the running code was checked out from (cached once).
function getVersion() {
    if (cached) return cached;
    try {
        const full = execSync("git rev-parse HEAD", {
            cwd: __dirname,
            stdio: ["ignore", "pipe", "ignore"]
        }).toString().trim();
        if (/^[0-9a-f]{40}$/.test(full)) {
            cached = { short: full.slice(0, 7), full, url: `${REPOSITORY_URL}/commit/${full}` };
            return cached;
        }
    } catch {
        // not a git checkout: fall through.
    }
    cached = { short: "unknown", full: null, url: null };
    return cached;
}

module.exports = { getVersion, REPOSITORY_URL };
