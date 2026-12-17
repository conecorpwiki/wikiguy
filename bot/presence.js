const { ActivityType } = require("discord.js");

// Rotated every five minutes.
const STATUS_OPTIONS = [
    { type: ActivityType.Watching, text: "wiki pages" },
    { type: 4, text: "just send [[a page]] or {{:a page}}!" },
    { type: 4, text: "edit your message and my embed will too!" },
    { type: 4, text: "react with :wastebasket: on my messages & i'll delete!" }
];

const STATUS_INTERVAL_MS = 5 * 60 * 1000;
let statusIndex = 0;

function applyStatus(client) {
    if (!client || !client.user) return;
    const status = STATUS_OPTIONS[statusIndex];
    try {
        client.user.setPresence({
            activities: [{ name: status.text, type: status.type }],
            status: "online"
        });
    } catch (err) {
        console.error("Failed to set Discord status:", err);
    }
}

// Sets the current status and moves to the next one.
function setDefaultStatus(client, advance = false) {
    if (advance) statusIndex = (statusIndex + 1) % STATUS_OPTIONS.length;
    applyStatus(client);
}

function startStatusRotation(client) {
    setDefaultStatus(client);
    const timer = setInterval(() => setDefaultStatus(client, true), STATUS_INTERVAL_MS);
    timer.unref?.();
    return timer;
}

module.exports = { startStatusRotation, setDefaultStatus, STATUS_OPTIONS, STATUS_INTERVAL_MS };
