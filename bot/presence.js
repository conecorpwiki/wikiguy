// Statuses are not customisable: the bot always shows the same simple activity.
function setDefaultStatus(client) {
    if (!client || !client.user) return;
    try {
        client.user.setPresence({
            activities: [{ name: "wiki pages", type: 3 }], // 3 = Watching
            status: "online"
        });
    } catch (err) {
        console.error("Failed to set Discord status:", err);
    }
}

module.exports = { setDefaultStatus };
