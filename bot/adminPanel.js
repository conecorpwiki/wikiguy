const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    CheckboxGroupBuilder,
    CheckboxGroupOptionBuilder,
    ContainerBuilder,
    FileUploadBuilder,
    LabelBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags,
    ModalBuilder,
    PermissionFlagsBits,
    SectionBuilder,
    StringSelectMenuBuilder,
    TextDisplayBuilder,
    TextInputBuilder,
    TextInputStyle
} = require("discord.js");
const { WIKIS, COMMANDS, FEATURES, SPEEDRUN_PRESETS } = require("../config.js");
const {
    setServerOverrides,
    resetServerOverrides,
    getServerCommandEnabled,
    getServerFeature,
    getSpeedrunPresetEnabled,
    getEnabledWikiKeys,
    getDefaultWikiKey,
    getServerProfile,
    isAdminUser,
    applyServerProfile
} = require("../functions/serverConfig.js");
const { syncGuildCommands } = require("./commands.js");

const EDIT_PREFIX = "admin:edit:";
const MODAL_PREFIX = "admin:modal:";
const SELECT_WIKIS = "admin:select:wikis";
const SELECT_DEFAULT_WIKI = "admin:select:defaultWiki";
const RESET_ID = "admin:reset";
const CLOSE_ID = "admin:close";

// admin/config themselves are always available, so they are not toggles.
const TOGGLEABLE_COMMANDS = Object.keys(COMMANDS).filter(name => name !== "admin" && name !== "config");

function hasAdminAccess(interaction) {
    return Boolean(
        interaction.inGuild?.() &&
        interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild) &&
        isAdminUser(interaction.user.id)
    );
}

function checkMark(value) {
    return value ? "✅" : "❌";
}

function buildPanel(guild, note = null) {
    const profile = getServerProfile(guild.id);
    const enabledWikis = getEnabledWikiKeys(guild.id);
    const defaultWiki = getDefaultWikiKey(guild.id);

    const commandLines = TOGGLEABLE_COMMANDS
        .map(name => `${checkMark(getServerCommandEnabled(guild.id, name))} \`/${name}\``)
        .join(" · ");
    const featureLines = Object.keys(FEATURES)
        .map(name => `${checkMark(getServerFeature(guild.id, name))} ${name}`)
        .join(" · ");
    const speedrunLines = Object.keys(SPEEDRUN_PRESETS)
        .map(name => `${checkMark(getSpeedrunPresetEnabled(guild.id, name))} ${SPEEDRUN_PRESETS[name].label}`)
        .join(" · ");

    const text = [
        `## /admin · ${guild.name}`,
        profile.bio ? `-# ${profile.bio}` : null,
        `**Nickname:** ${profile.name || "*not set*"}`,
        `**Default wiki:** ${defaultWiki ? WIKIS[defaultWiki].name : "*channel mapping / global default*"}`,
        `**Enabled wikis:** ${enabledWikis.map(key => WIKIS[key].name).join(", ") || "*none*"}`,
        `**Commands:** ${commandLines}`,
        `**Features:** ${featureLines}`,
        `**Speedrun presets:** ${speedrunLines}`,
        note ? `\n> ${note}` : null,
        `-# Saved values override \`editMe\` in config.js.`
    ].filter(Boolean).join("\n");

    const container = new ContainerBuilder();
    const isImageUrl = value => typeof value === "string" && /^https?:\/\/\S+$/i.test(value);
    if (isImageUrl(profile.pfp)) {
        const section = new SectionBuilder()
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
            .setThumbnailAccessory(thumbnail => thumbnail.setURL(profile.pfp));
        container.addSectionComponents(section);
    } else {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
    }

    if (isImageUrl(profile.banner)) {
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(profile.banner))
        );
    }

    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`${EDIT_PREFIX}pfp`).setLabel("Profile picture").setEmoji("👤").setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`${EDIT_PREFIX}bio`).setLabel("Bio").setEmoji("📝").setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`${EDIT_PREFIX}banner`).setLabel("Banner").setEmoji("🖼️").setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`${EDIT_PREFIX}commands`).setLabel("Commands").setEmoji("⌨️").setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(`${EDIT_PREFIX}features`).setLabel("Customise features").setEmoji("🧩").setStyle(ButtonStyle.Secondary)
        )
    );
    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`${EDIT_PREFIX}speedrun`).setLabel("Speedrun presets").setEmoji("⏱️").setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId(RESET_ID).setLabel("Reset to config.js").setEmoji("↩️").setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(CLOSE_ID).setLabel("Close").setStyle(ButtonStyle.Secondary)
        )
    );
    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(SELECT_WIKIS)
                .setPlaceholder("Enabled wiki presets")
                .setMinValues(1)
                .setMaxValues(Object.keys(WIKIS).length)
                .addOptions(Object.entries(WIKIS).map(([key, wiki]) => ({
                    label: String(wiki.name).slice(0, 100),
                    value: key,
                    description: String(wiki.game || "").slice(0, 100),
                    default: enabledWikis.includes(key)
                })))
        )
    );
    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(SELECT_DEFAULT_WIKI)
                .setPlaceholder("Default wiki preset")
                .addOptions((enabledWikis.length ? enabledWikis : Object.keys(WIKIS)).slice(0, 25).map(key => ({
                    label: String(WIKIS[key].name).slice(0, 100),
                    value: key,
                    default: key === defaultWiki
                })))
        )
    );

    return container;
}

function buildPanelPayload(guild, { ephemeral = true, note = null } = {}) {
    return {
        components: [buildPanel(guild, note)],
        flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0)
    };
}

async function handleAdminCommand(interaction) {
    if (!interaction.inGuild()) {
        return interaction.reply({
            content: "This command can only be used in a server.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }
    if (!interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild)) {
        return interaction.reply({
            content: "You need the **Manage Server** permission to use this command.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }
    if (!isAdminUser(interaction.user.id)) {
        return interaction.reply({
            content: "You are not allowed to configure this bot.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }
    return interaction.reply(buildPanelPayload(interaction.guild)).catch(() => {});
}

function textInput({ id, value, style = TextInputStyle.Short, required = false, placeholder }) {
    const input = new TextInputBuilder()
        .setCustomId(id)
        .setStyle(style)
        .setRequired(required);
    if (value) input.setValue(String(value).slice(0, 4000));
    if (placeholder) input.setPlaceholder(placeholder);
    return input;
}

function fileUpload({ id, maxValues = 1 }) {
    return new FileUploadBuilder()
        .setCustomId(id)
        .setMinValues(0)
        .setMaxValues(maxValues)
        .setRequired(false);
}

function firstUploadedFile(fields, customId) {
    try {
        const files = fields.getUploadedFiles(customId);
        if (!files) return null;
        if (typeof files.first === "function") return files.first() || null;
        return [...files.values()][0] || null;
    } catch {
        return null;
    }
}

function checkboxGroup({ id, options }) {
    return new CheckboxGroupBuilder().setCustomId(id).addOptions(
        options.map(option => new CheckboxGroupOptionBuilder()
            .setLabel(String(option.label).slice(0, 100))
            .setValue(option.value)
            .setDefault(Boolean(option.default)))
    );
}

function buildModal(type, guild) {
    const profile = getServerProfile(guild.id);
    const modal = new ModalBuilder().setCustomId(`${MODAL_PREFIX}${type}`);

    if (type === "pfp") {
        modal.setTitle("Profile picture").addLabelComponents(
            new LabelBuilder().setLabel("Upload an image (optional)").setFileUploadComponent(
                fileUpload({ id: "pfp_file" })
            ),
            new LabelBuilder().setLabel("…or paste an image URL (empty removes it)").setTextInputComponent(
                textInput({ id: "pfp", value: profile.pfp, placeholder: "https://example.com/avatar.png" })
            )
        );
    } else if (type === "bio") {
        modal.setTitle("Bio & nickname").addLabelComponents(
            new LabelBuilder().setLabel("Nickname (empty removes it)").setTextInputComponent(
                textInput({ id: "name", value: profile.name })
            ),
            new LabelBuilder().setLabel("Bio (empty removes it)").setTextInputComponent(
                textInput({ id: "bio", value: profile.bio, style: TextInputStyle.Paragraph })
            )
        );
    } else if (type === "banner") {
        modal.setTitle("Banner").addLabelComponents(
            new LabelBuilder().setLabel("Upload an image (optional)").setFileUploadComponent(
                fileUpload({ id: "banner_file" })
            ),
            new LabelBuilder().setLabel("…or paste an image URL (empty removes it)").setTextInputComponent(
                textInput({ id: "banner", value: profile.banner, placeholder: "https://example.com/banner.png" })
            )
        );
    } else if (type === "commands") {
        modal.setTitle("Commands").addLabelComponents(
            new LabelBuilder().setLabel("Enabled commands").setCheckboxGroupComponent(
                checkboxGroup({
                    id: "commands",
                    options: TOGGLEABLE_COMMANDS.map(name => ({
                        label: `/${name}`,
                        value: name,
                        default: getServerCommandEnabled(guild.id, name)
                    }))
                })
            )
        );
    } else if (type === "features") {
        modal.setTitle("Features").addLabelComponents(
            new LabelBuilder().setLabel("Enabled features").setCheckboxGroupComponent(
                checkboxGroup({
                    id: "features",
                    options: Object.keys(FEATURES).map(name => ({
                        label: name,
                        value: name,
                        default: getServerFeature(guild.id, name)
                    }))
                })
            )
        );
    } else if (type === "speedrun") {
        modal.setTitle("Speedrun presets").addLabelComponents(
            new LabelBuilder().setLabel("Presets shown in /speedrun").setCheckboxGroupComponent(
                checkboxGroup({
                    id: "speedrun",
                    options: Object.keys(SPEEDRUN_PRESETS).map(name => ({
                        label: SPEEDRUN_PRESETS[name].label,
                        value: name,
                        default: getSpeedrunPresetEnabled(guild.id, name)
                    }))
                })
            )
        );
    } else {
        return null;
    }
    return modal;
}

async function refreshPanel(interaction, note = null) {
    return interaction.update({ components: [buildPanel(interaction.guild, note)] }).catch(() => {});
}

async function handleAdminModal(interaction) {
    if (!hasAdminAccess(interaction)) {
        return interaction.reply({
            content: "You are not allowed to configure this bot.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    const type = interaction.customId.slice(MODAL_PREFIX.length);
    const guildId = interaction.guildId;
    const changed = [];
    let registrationChanged = false;

    if (type === "pfp") {
        const file = firstUploadedFile(interaction.fields, "pfp_file");
        const url = interaction.fields.getTextInputValue("pfp").trim();
        setServerOverrides(guildId, { pfp: file?.url || url });
        changed.push("pfp");
    } else if (type === "bio") {
        setServerOverrides(guildId, {
            name: interaction.fields.getTextInputValue("name").trim(),
            bio: interaction.fields.getTextInputValue("bio").trim()
        });
        changed.push("name", "bio");
    } else if (type === "banner") {
        const file = firstUploadedFile(interaction.fields, "banner_file");
        const url = interaction.fields.getTextInputValue("banner").trim();
        setServerOverrides(guildId, { banner: file?.url || url });
        changed.push("banner");
    } else if (type === "commands") {
        const selected = interaction.fields.getCheckboxGroup("commands");
        const commands = {};
        for (const name of TOGGLEABLE_COMMANDS) commands[name] = selected.includes(name);
        setServerOverrides(guildId, { commands });
        registrationChanged = true;
    } else if (type === "features") {
        const selected = interaction.fields.getCheckboxGroup("features");
        const features = {};
        for (const name of Object.keys(FEATURES)) features[name] = selected.includes(name);
        setServerOverrides(guildId, { features });
    } else if (type === "speedrun") {
        const selected = interaction.fields.getCheckboxGroup("speedrun");
        const speedrunPresets = {};
        for (const name of Object.keys(SPEEDRUN_PRESETS)) speedrunPresets[name] = selected.includes(name);
        setServerOverrides(guildId, { speedrunPresets });
        registrationChanged = true;
    } else {
        return;
    }

    if (registrationChanged) {
        await syncGuildCommands(interaction.guild).catch(error =>
            console.warn("Failed to re-register commands:", error.message)
        );
    }

    let note = null;
    if (changed.length > 0) {
        try {
            await applyServerProfile(interaction.guild, changed);
        } catch (error) {
            console.warn("Failed to apply server profile:", error.message);
            note = `Saved, but Discord rejected the profile update: ${error.message}`;
        }
    }
    return refreshPanel(interaction, note);
}

// Returns true when the interaction belonged to the /admin panel.
async function handleAdminInteraction(interaction) {
    if (interaction.isChatInputCommand?.() &&
        (interaction.commandName === "admin" || interaction.commandName === "config")) {
        await handleAdminCommand(interaction);
        return true;
    }

    if (interaction.isModalSubmit?.() && interaction.customId.startsWith(MODAL_PREFIX)) {
        await handleAdminModal(interaction);
        return true;
    }

    if (interaction.isButton?.() && interaction.customId.startsWith(EDIT_PREFIX)) {
        if (!hasAdminAccess(interaction)) {
            await interaction.reply({ content: "You are not allowed to configure this bot.", flags: MessageFlags.Ephemeral }).catch(() => {});
            return true;
        }
        const modal = buildModal(interaction.customId.slice(EDIT_PREFIX.length), interaction.guild);
        if (modal) await interaction.showModal(modal).catch(err => console.warn("Failed to show admin modal:", err.message));
        return true;
    }

    if (interaction.isButton?.() && interaction.customId === RESET_ID) {
        if (!hasAdminAccess(interaction)) return true;
        resetServerOverrides(interaction.guildId);
        await syncGuildCommands(interaction.guild).catch(error =>
            console.warn("Failed to re-register commands:", error.message)
        );
        return refreshPanel(interaction, "Reset to config.js defaults.").then(() => true);
    }

    if (interaction.isButton?.() && interaction.customId === CLOSE_ID) {
        await interaction.deleteReply().catch(() => {});
        return true;
    }

    if (interaction.isStringSelectMenu?.() && interaction.customId === SELECT_WIKIS) {
        if (!hasAdminAccess(interaction)) return true;
        setServerOverrides(interaction.guildId, { wikis: interaction.values });
        const currentDefault = getDefaultWikiKey(interaction.guildId);
        if (currentDefault && !interaction.values.includes(currentDefault)) {
            setServerOverrides(interaction.guildId, { defaultWiki: interaction.values[0] });
        }
        await syncGuildCommands(interaction.guild).catch(error =>
            console.warn("Failed to re-register commands:", error.message)
        );
        return refreshPanel(interaction).then(() => true);
    }

    if (interaction.isStringSelectMenu?.() && interaction.customId === SELECT_DEFAULT_WIKI) {
        if (!hasAdminAccess(interaction)) return true;
        setServerOverrides(interaction.guildId, { defaultWiki: interaction.values[0] });
        return refreshPanel(interaction).then(() => true);
    }

    return false;
}

module.exports = { handleAdminInteraction, buildPanel, buildModal };
