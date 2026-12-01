const { BOT_NAME } = require("../config.js");

let discordBotName;

function getBotName() {
    return BOT_NAME || discordBotName || "Discord bot";
}

function setDiscordBotName(name) {
    if (!BOT_NAME && name) discordBotName = name;
}

// Single source of truth for the HTTP User-Agent sent to MediaWiki APIs.
// Format follows the target wiki's user agent policy (e.g. Miraheze Tech:User Agents):
//   "Wiki bot for Discord (<bot name>); <repository URL>"
// Do not mimic a browser UA; keep contact details (repo URL) present.
function getBotUserAgent() {
    return `Wiki bot for Discord (${getBotName()}); https://github.com/conecorpwiki/wikiguy`;
}

module.exports = { getBotName, setDiscordBotName, getBotUserAgent };
