require('dotenv').config();
console.warn("[deprecated] config.js is being phased out; servers are configured with /admin.");
require("./initialise");

const { WEB_SERVER } = require("./config.js");

if (WEB_SERVER) require("./bot/server");
