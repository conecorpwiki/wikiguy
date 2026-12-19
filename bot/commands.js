const { WIKIS, COSMETIC, UPLOAD } = require("../config.js");
const {
    getEnabledWikiKeys,
    getServerWikis,
    getServerCommandEnabled,
    isSpeedrunGameEnabled,
    getServerFeature,
    isServerConfigured
} = require("../functions/serverConfig.js");
const { uploadCommand } = require("./uploadfile.js");
const { hasContributionScores } = require("../functions/contribs.js");
const {
    SB64_CATEGORIES,
    SB64_CHARACTER_CHOICES,
    SR_FILTER_CHOICES,
    SR_VERSION_CHOICES,
    SR_LEVELS,
    SR_EVENTS_CHOICES,
    SB64_CATEGORY_IDS,
    SB64_LEVEL_IDS,
    SB64_VARIABLES,
    SB64_DEFAULTS,
    SR_CATEGORY_IDS,
    SR_VARIABLES,
    SR_DEFAULTS,
    ABJ_CATEGORIES,
    UTG_CATEGORIES,
    UTG_FIRST_TO_THE_TOKEN_SUBCATEGORIES,
    UFG_CATEGORIES
} = require("../functions/speedrun.js");

const wikiChoices = Object.entries(WIKIS).map(([key, wiki]) => ({
    name: wiki.name,
    value: key
}));
const wikiOption = (required = true) => ({
    name: 'wiki',
    description: 'The wiki to search in',
    type: 3,
    required,
    choices: wikiChoices
});
const ephemeralOption = {
    name: 'ephemeral',
    description: 'Only show the response to you',
    type: 5,
    required: false
};

const allCommands = [
    {
        name: 'speedrun',
        description: 'View speedrun leaderboards',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            {
                name: 'sb64',
                description: 'SUPER BLOX 64\'s speedrun leaderboard',
                type: 1, // subcommand
                options: [
                    {
                        name: 'category',
                        description: 'The category to view',
                        type: 3, // string
                        required: true,
                        choices: SB64_CATEGORIES
                    },
                    {
                        name: 'character',
                        description: 'Filter by character',
                        type: 3, // string
                        required: false,
                        choices: SB64_CHARACTER_CHOICES
                    },
                    {
                        name: 'glitches',
                        description: 'Filter by glitch category',
                        type: 5, // boolean
                        required: false
                    },
                    ephemeralOption
                ]
            },
            {
                name: 'sr',
                description: 'Superstar Racers\' speedrun leaderboard',
                type: 1, // subcommand
                options: [
                    {
                        name: 'filter',
                        description: 'The filter to apply',
                        type: 3, // string
                        required: true,
                        choices: SR_FILTER_CHOICES
                    },
                    {
                        name: 'version',
                        description: 'The version to view',
                        type: 3, // string
                        required: true,
                        choices: SR_VERSION_CHOICES
                    },
                    {
                        name: 'level',
                        description: 'The level to view (only works with Individual map filter)',
                        type: 3, // string
                        required: false,
                        choices: SR_LEVELS
                    },
                    {
                        name: 'events',
                        description: 'Filter by events',
                        type: 3, // string
                        required: false,
                        choices: SR_EVENTS_CHOICES
                    },
                    ephemeralOption
                ]
            },
            {
                name: 'abj',
                description: 'A Block\'s Journey\'s speedrun leaderboard',
                type: 1, // subcommand
                options: [
                    {
                        name: 'category',
                        description: 'The category to view',
                        type: 3, // string
                        required: true,
                        choices: ABJ_CATEGORIES
                    },
                    ephemeralOption
                ]
            },
            {
                name: 'utg',
                description: 'untitled tag game\'s speedrun leaderboard',
                type: 1, // subcommand
                options: [
                    {
                        name: 'category',
                        description: 'The category to view',
                        type: 3, // string
                        required: true,
                        choices: UTG_CATEGORIES
                    },
                    {
                        name: 'subcategory',
                        description: 'The subcategory to view (if applicable)',
                        type: 3, // string
                        required: false,
                        choices: UTG_FIRST_TO_THE_TOKEN_SUBCATEGORIES
                    },
                    ephemeralOption
                ]
            },
            {
                name: 'ufg',
                description: 'untitled farming game\'s speedrun leaderboard',
                type: 1, // subcommand
                options: [
                    {
                        name: 'category',
                        description: 'The category to view',
                        type: 3, // string
                        required: true,
                        choices: UFG_CATEGORIES
                    },
                    ephemeralOption
                ]
            }
        ]
    },
    {
        name: 'contribs',
        description: 'View wiki contribution scores',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            wikiOption(true),
            {
                name: 'category',
                description: 'The time period to view contribution scores for',
                type: 3, // string
                required: false,
                choices: [
                    { name: 'Last 7 days', value: '7' },
                    { name: 'Last 30 days', value: '30' },
                    { name: 'All time', value: '0' }
                ]
            },
            ephemeralOption
        ]
    },
    {
        name: 'wiki',
        description: 'Get a link to a wiki',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            wikiOption(true),
            ephemeralOption
        ]
    },
    {
        name: 'game',
        description: 'View details about a Roblox game',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            {
                name: 'game',
                description: 'A Roblox game link or place ID',
                type: 3, // string
                required: true
            }
        ]
    },
    {
        name: 'parse',
        description: 'Search for a page or file on a wiki',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            {
                name: 'page',
                description: 'Search for a wiki page',
                type: 1, // subcommand
                options: [
                    wikiOption(true),
                    {
                        name: 'page',
                        description: 'The page to search for',
                        type: 3, // string
                        required: true,
                        autocomplete: true
                    },
                    {
                        name: 'section',
                        description: 'An optional section to search for',
                        type: 3, // string
                        required: false,
                        autocomplete: true
                    },
                    ephemeralOption
                ]
            },
            {
                name: 'file',
                description: 'Search for a wiki file',
                type: 1, // subcommand
                options: [
                    wikiOption(true),
                    {
                        name: 'file',
                        description: 'The file to search for',
                        type: 3, // string
                        required: true,
                        autocomplete: true
                    },
                    ephemeralOption
                ]
            }
        ]
    },
    {
        name: 'user',
        description: 'View a wiki user profile',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            wikiOption(true),
            { name: 'username', description: 'The wiki username', type: 3, required: true, autocomplete: true },
            ephemeralOption
        ]
    },
    {
        name: 'random',
        description: 'View a random wiki page',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            wikiOption(false),
            {
                name: 'category',
                description: 'Random page from a category',
                type: 3, // string
                required: false,
                autocomplete: true
            },
            {
                name: 'redirect',
                description: 'Only random redirect pages',
                type: 5, // boolean
                required: false
            },
            {
                name: 'rootpage',
                description: 'Only choose pages without subpages',
                type: 5,
                required: false
            },
            ephemeralOption
        ]
    },
    {
        name: 'panel',
        description: 'Configure & setup the bot for this server in an admin panel',
        integrationTypes: [0],
        contexts: [0],
        // visible to everyone; the handler checks MANAGE_SERVER + the allowlist.
        options: []
    },
    {
        name: 'config',
        description: 'Configuration utilities',
        integrationTypes: [0, 1],
        contexts: [0, 1, 2],
        options: [
            {
                name: 'export',
                description: 'Export this server configuration as a code',
                type: 1, // SUB_COMMAND
                options: []
            }
        ]
    }
];

// commands that are registered in a single server instead of globally.
const cosmeticCommand = {
    name: 'cosmetic',
    description: 'View untitled tag game cosmetics',
    integrationTypes: [0, 1],
    contexts: [0, 1, 2],
    options: [
        {
            name: 'outfit',
            description: 'View an outfit',
            type: 1, // subcommand
            options: [
                { name: 'name', description: 'The outfit to view', type: 3, required: true, autocomplete: true },
                {
                    name: 'game',
                    description: 'Filter by game',
                    type: 3,
                    required: false,
                    choices: [{ name: 'Legacy', value: 'Legacy' }, { name: 'Recode', value: 'Recode' }]
                },
                ephemeralOption
            ]
        }
    ]
};

// all commands stay in the list: config.js only sets the default, and each
// server decides with /admin what it registers.
const commands = allCommands;

// slash command descriptions, reused by the /admin commands checkbox group.
const COMMAND_DESCRIPTIONS = Object.fromEntries(
    [...allCommands, cosmeticCommand, uploadCommand].map(command => [command.name, command.description])
);

// --- per-server registration ---
// commands are registered per server, so a command that's disabled for a
// server simply doesn't exist there. dms get their own global registration.

function getWikiChoicesFor(guildId, commandName = null) {
    const catalogue = getServerWikis(guildId);
    return getEnabledWikiKeys(guildId)
        // /contribs only offers wikis that have the ContributionScores extension.
        .filter(key => commandName !== "contribs" || contribsSupport.get(catalogue[key]?.apiEndpoint) !== false)
        .map(key => ({ name: catalogue[key].name, value: key }));
}

// apiEndpoint -> whether the wiki has the ContributionScores extension.
const contribsSupport = new Map();

// Fills the cache for one server before its commands are registered.
async function refreshContribsSupport(guildId) {
    const catalogue = getServerWikis(guildId);
    await Promise.all(getEnabledWikiKeys(guildId).map(async key => {
        const wiki = catalogue[key];
        if (!wiki?.apiEndpoint) return;
        contribsSupport.set(wiki.apiEndpoint, await hasContributionScores(wiki));
    }));
}

function isSpeedrunSubcommandEnabled(guildId, subcommand) {
    return isSpeedrunGameEnabled(guildId, subcommand);
}

// keeps only the wiki choices this server enabled; hides the option when the
// server has a single wiki (that wiki is used automatically). commands with
// autocomplete show every wiki name as the user types.
function applyWikiChoices(options, wikiChoices, useAutocomplete = true, keepWhenSingle = false) {
    return (options || [])
        .filter(option => !(option.name === 'wiki' && wikiChoices.length <= 1 && !keepWhenSingle))
        .map(option => {
            const copy = { ...option };
            if (Array.isArray(option.options)) {
                copy.options = applyWikiChoices(option.options, wikiChoices, useAutocomplete, keepWhenSingle);
            }
            if (option.name === 'wiki') {
                if (useAutocomplete || option.autocomplete || wikiChoices.length > 25) {
                    copy.autocomplete = true;
                    delete copy.choices;
                } else {
                    copy.choices = wikiChoices;
                }
            }
            return copy;
        });
}

// dm replies are already private, so the ephemeral option is dropped there.
function stripEphemeral(options) {
    return (options || [])
        .filter(option => option.name !== 'ephemeral')
        .map(option => Array.isArray(option.options)
            ? { ...option, options: stripEphemeral(option.options) }
            : option);
}

function scopeCommand(command, dm) {
    return {
        ...command,
        // private channels need user installation; guild registration stays guild-only.
        integrationTypes: dm ? [0, 1] : [0],
        contexts: dm ? [1, 2] : [0]
    };
}

function buildGuildCommands(guildId) {
    // a server that hasn't been set up yet only gets the setup commands.
    if (!isServerConfigured(guildId)) {
        return commands
            .filter(command => command.name === "panel" || command.name === "setup")
            .map(command => scopeCommand(structuredClone(command), false));
    }

    const list = [];

    for (const base of commands) {
        if (!getServerCommandEnabled(guildId, base.name)) continue;
        // /contribs only exists while contribution scores are enabled.
        if (base.name === 'contribs' && !getServerFeature(guildId, 'contributionScores')) continue;
        const command = structuredClone(base);
        command.options = applyWikiChoices(command.options, getWikiChoicesFor(guildId, base.name), command.name !== 'random');
        if (command.name === 'speedrun') {
            command.options = command.options.filter(option => isSpeedrunSubcommandEnabled(guildId, option.name));
            // discord rejects a command with no options left.
            if (command.options.length === 0) continue;
        }
        list.push(scopeCommand(command, false));
    }

    if (String(guildId) === String(UPLOAD?.guildId) && getServerCommandEnabled(guildId, 'upload') && getServerFeature(guildId, 'uploads')) {
        list.push(scopeCommand(structuredClone(uploadCommand), false));
    }
    if (String(guildId) === String(COSMETIC?.guildId) && getServerCommandEnabled(guildId, 'cosmetic')) {
        list.push(scopeCommand(structuredClone(cosmeticCommand), false));
    }

    return list;
}

// dms use a url option instead of the wiki key option.
function toUrlOptions(options) {
    return (options || []).map(option => {
        if (option.name === 'wiki') {
            const { choices, ...rest } = option;
            return {
                ...rest,
                name: 'url',
                description: 'The wiki URL (https:// is optional)',
                autocomplete: true
            };
        }
        if (Array.isArray(option.options)) {
            return { ...option, options: toUrlOptions(option.options) };
        }
        return option;
    });
}

// dm/private-channel copies of the commands. server-only commands stay out.
// they're not filtered by the global COMMANDS defaults: there's no server
// configuration to decide for a dm, and every command stays available.
function buildDmCommands() {
    const wikiChoices = Object.entries(WIKIS).map(([key, wiki]) => ({ name: wiki.name, value: key }));
    const list = [];

    for (const base of commands) {
        if (base.name === 'panel' || base.name === 'setup') continue;
        if (base.name === 'contribs' && !getServerFeature(null, 'contributionScores')) continue;
        const command = structuredClone(base);
        // keep the wiki option even with a single wiki, and drop ephemeral.
        command.options = stripEphemeral(applyWikiChoices(command.options, wikiChoices, base.name !== 'random', true));
        // dms take the wiki as a URL instead of a preset key.
        command.options = toUrlOptions(command.options);
        if (command.name === 'speedrun') {
            command.options = command.options.filter(option => isSpeedrunSubcommandEnabled(null, option.name));
            if (command.options.length === 0) continue;
        }
        list.push(scopeCommand(command, true));
    }

    return list;
}

async function syncGuildCommands(guild) {
    if (!guild?.commands?.set) return null;
    // Know which wikis support contribution scores before building the choices.
    await refreshContribsSupport(guild.id);
    return guild.commands.set(buildGuildCommands(guild.id));
}

module.exports = {
    commands,
    cosmeticCommand,
    COMMAND_DESCRIPTIONS,
    buildGuildCommands,
    buildDmCommands,
    syncGuildCommands,
    SB64_CATEGORY_IDS,
    SB64_LEVEL_IDS,
    SB64_VARIABLES,
    SB64_DEFAULTS,
    SR_CATEGORY_IDS,
    SR_FILTER_CHOICES,
    SR_VERSION_CHOICES,
    SR_VARIABLES,
    SR_DEFAULTS
};
