const fs = require("fs");
const path = require("path");

// All runtime state files live in monitor/.
const MONITOR_DIR = path.join(__dirname, "..", "monitor");

// Returns the state file path, moving an old file into monitor/ the first time
// so existing baselines survive the change.
function resolveStateFile(name, legacyNames = []) {
    const target = path.join(MONITOR_DIR, name);
    if (!fs.existsSync(target)) {
        for (const legacy of legacyNames) {
            const oldPath = path.join(__dirname, "..", legacy);
            if (!fs.existsSync(oldPath)) continue;
            try {
                fs.mkdirSync(MONITOR_DIR, { recursive: true });
                fs.renameSync(oldPath, target);
                console.log(`Moved ${legacy} to monitor/${name}.`);
                // Drop the old folder when it is now empty (never the repo root).
                const legacyDir = path.dirname(oldPath);
                if (legacyDir !== path.join(__dirname, "..")) {
                    try {
                        if (fs.readdirSync(legacyDir).length === 0) fs.rmdirSync(legacyDir);
                    } catch {}
                }
            } catch (error) {
                console.warn(`Could not move ${legacy} to monitor/${name}:`, error.message);
                // Keep using the readable legacy file instead of starting fresh.
                return oldPath;
            }
            break;
        }
    }
    return target;
}

module.exports = { MONITOR_DIR, resolveStateFile };
