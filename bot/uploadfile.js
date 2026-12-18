const path = require("path");
const crypto = require("crypto");

const {
    WIKIS,
    UPLOAD
} = require("../config.js");
const { fetch, assertJsonResponse } = require("../functions/utils.js");
const { getBotUserAgent } = require("./name.js");
const { getServerFeature, getServerCommandEnabled, getEnabledWikiKeys, getDefaultWikiKey, getServerWiki, getServerWikis, getCustomWikis, getUploadConfig } = require("../functions/serverConfig.js");

const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    CheckboxGroupBuilder,
    ContainerBuilder,
    FileUploadBuilder,
    LabelBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags,
    ModalBuilder,
    StringSelectMenuBuilder,
    TextDisplayBuilder,
    TextInputBuilder,
    TextInputStyle
} = require("discord.js");

const { buildFileContainer } = require("../functions/file.js");

let sharp = null;
try { sharp = require("sharp"); } catch (err) { console.warn("uploadfile: sharp not installed."); }

const COMMAND_NAME = "upload";
const UPLOAD_MODAL_PREFIX = "upload:modal:";
const MODIFICATIONS_MODAL_PREFIX = "upload:modsmodal:";
const RENAME_MODAL_PREFIX = "upload:renamemodal:";
const CATEGORIES_MODAL_PREFIX = "upload:catmodal:";

const WIKI_OPTION_DESCRIPTION = "Choose the wiki to upload the files to.";
const LICENSE_DESCRIPTION = "By default, it will use the unknown license template.";
const SUMMARY_DESCRIPTION = "Make it concise and brief. Line breaks supported. Do not add nonsensical information or spam.";

const LICENSES = [
    { value: "LSPLASH", label: "LSPLASH", description: "Screenshot, video, or other asset from the game" },
    { value: "CC-BY-SA", label: "CC-BY-SA", description: "Typically used when reuploading from Fandom wikis" },
    { value: "CC-BY-NC-SA", label: "CC-BY-NC-SA", description: "Creative Commons Attribution-NonCommercial-ShareAlike" },
    { value: "Public domain", label: "Public domain", description: "Ineligible for copyright or released into the public domain" },
    { value: "Google Material Symbols", label: "Google Material Symbols", description: "Google Material Symbols, licensed under Apache 2.0" },
    { value: "Copyright", label: "Copyright", description: "Typically used for your own files" },
    { value: "Unknown", label: "Unknown", description: "Unlicensed, or you are not sure of the license", default: true }
];

const MODIFICATIONS = [
    { value: "crop", label: "Crop empty space" },
    { value: "square", label: "Square" },
    { value: "monochrome", label: "Set monochrome" },
    { value: "flip-horizontal", label: "Flip horizontal" },
    { value: "flip-vertical", label: "Flip vertical" },
    { value: "rotate-90", label: "Rotate 90°" },
    { value: "rotate-180", label: "Rotate 180°" },
    { value: "rotate-270", label: "Rotate 270°" }
];

const LICENSE_VALUES = new Set(LICENSES.map(o => o.value));
const MODIFICATION_LABELS = new Map(MODIFICATIONS.map(o => [o.value, o.label]));
const MODIFICATION_VALUES = new Set(MODIFICATIONS.map(o => o.value));

const pendingUploads = new Map();
const sessionCache = new Map();
const loadingMessages = new Map();
const titleBlacklistCache = new Map();
// loading message ID -> { userId, filename } so concurrent /upload runs don't
// overwrite each other's requested filename.
const uploadFilenames = new Map();

class UploadError extends Error {}

const uploadCommand = {
    name: COMMAND_NAME,
    description: "Upload a file to the DOORS wikis",
    integrationTypes: [0],
    contexts: [0],
    options: [
        {
            name: 'name',
            description: "Use '-' to auto-generate. 'File:' prefix is optional and will be removed.",
            type: 3,
            required: false
        }
    ]
};

async function handleUploadInteraction(interaction) {
    if (interaction.isChatInputCommand() && interaction.commandName === COMMAND_NAME) {
        await handleUploadCommand(interaction);
        return true;
    }

    const uploadScoped =
        (interaction.isModalSubmit() && [UPLOAD_MODAL_PREFIX, MODIFICATIONS_MODAL_PREFIX, RENAME_MODAL_PREFIX, CATEGORIES_MODAL_PREFIX]
            .some(prefix => interaction.customId.startsWith(prefix))) ||
        (interaction.isStringSelectMenu() && interaction.customId.startsWith("upload:mods:")) ||
        (interaction.isButton() && interaction.customId.startsWith("upload:"));

    if (uploadScoped) {
        // Deny stays available so a pending upload can always be cleaned up.
        const isCleanup = interaction.isButton() && interaction.customId.startsWith("upload:deny:");
        if (!isCleanup) {
            if (interaction.guildId !== UPLOAD?.guildId) {
                await interaction.reply({ content: "This form is not available in this server.", flags: MessageFlags.Ephemeral }).catch(() => {});
                return true;
            }
            if (!getServerFeature(interaction.guildId, "uploads")) {
                await interaction.reply({ content: "Uploads are disabled in this server.", flags: MessageFlags.Ephemeral }).catch(() => {});
                return true;
            }
        }
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith(UPLOAD_MODAL_PREFIX)) {
        await handleUploadModal(interaction);
        return true;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith(MODIFICATIONS_MODAL_PREFIX)) {
        await handleModificationsModal(interaction);
        return true;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith(RENAME_MODAL_PREFIX)) {
        await handleRenameModal(interaction);
        return true;
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith(CATEGORIES_MODAL_PREFIX)) {
        await handleCategoriesModal(interaction);
        return true;
    }

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith("upload:mods:")) {
        await handleModsSelect(interaction);
        return true;
    }

    if (interaction.isButton() && interaction.customId.startsWith("upload:")) {
        await handleUploadButton(interaction);
        return true;
    }

    return false;
}

async function handleUploadCommand(interaction) {
    if (interaction.guildId !== UPLOAD?.guildId) {
        return interaction.reply({
            content: "This command is not available in this server.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    // A stale registration can still invoke it after the command was disabled.
    if (!getServerCommandEnabled(interaction.guildId, "upload")) {
        return interaction.reply({
            content: "This command is not available in this server.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    if (!getServerFeature(interaction.guildId, "uploads")) {
        return interaction.reply({
            content: "Uploads are disabled in this server.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    if (!hasAnyUploadCredentials()) {
        return interaction.reply({
            content: "Uploads are not configured yet. Set WIKI_BOT_USERNAME and WIKI_BOT_PASSWORD, or per-wiki/per-server overrides like WIKI_BOT_USERNAME_<WIKI_KEY>, in the bot environment.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    let providedFilename = null;
    const nameOption = interaction.options.data.some(option => option.name === "name")
        ? interaction.options.getString("name")
        : null;
    if (nameOption) {
        let value = nameOption.trim();
        if (/^file:/i.test(value)) {
            value = value.replace(/^file:/i, "").trim();
        }
        if (value && value !== "-") {
            providedFilename = value;
        }
    }

    const loadingMessage = await sendLoadingMessage(interaction, providedFilename);
    if (loadingMessage && providedFilename) {
        if (uploadFilenames.size > 100) {
            uploadFilenames.delete(uploadFilenames.keys().next().value);
        }
        uploadFilenames.set(loadingMessage.id, { userId: interaction.user.id, filename: providedFilename });
    }

    try {
        await interaction.showModal(buildUploadModal(loadingMessage?.id, interaction.guildId));
    } catch (err) {
        console.error("Failed to open /upload modal:", err);
        if (loadingMessage) await loadingMessage.delete().catch(() => {});
        const payload = {
            content: "Could not open the upload form. Please try again.",
            flags: MessageFlags.Ephemeral
        };
        if (interaction.replied || interaction.deferred) {
            await interaction.followUp(payload).catch(() => {});
        } else {
            await interaction.reply(payload).catch(() => {});
        }
    }
}

/**
 * Sends the public "is uploading a file" message and remembers it by id so the
 * upload preview can edit it once the upload finishes.
 */
async function sendLoadingMessage(interaction, filename = null) {
    const files = filename ? [{ filename }] : [];
    try {
        const message = await interaction.channel?.send({
            content: formatUploadingContent(interaction.user.username, files),
            allowedMentions: { parse: [], repliedUser: false }
        });
        if (message) loadingMessages.set(message.id, message);
        return message || null;
    } catch (err) {
        console.warn("Could not send the loading message:", err.message);
        return null;
    }
}

/**
 * Builds "@user is uploading a file `file.png`, ..." without any mention syntax.
 */
function formatUploadingContent(username, files, verb = "is uploading a file") {
    const names = (files || []).map(file => `\`${file.filename}\``).join(", ");
    return truncateText(`@${username} ${verb}${names ? ` ${names}` : "..."}`, 2000);
}

function buildUploadModal(loadingMessageId, guildId = null) {
    const enabledWikiKeys = getEnabledWikiKeys(guildId);
    const defaultWikiKey = getDefaultWikiKey(guildId);
    const catalogue = getServerWikis(guildId);
    const wikiSelect = new StringSelectMenuBuilder()
        .setCustomId("upload:wiki")
        .setPlaceholder("Choose a wiki")
        .setRequired(true)
        .addOptions(Object.entries(catalogue)
            .filter(([key]) => enabledWikiKeys.includes(key))
            .map(([key, wiki]) => ({
                label: wiki.name,
                value: key,
                description: String(wiki.baseUrl || key).replace(/^https?:\/\//, "").slice(0, 100),
                default: defaultWikiKey ? key === defaultWikiKey : wiki.default === true
            })));

    const fileUpload = new FileUploadBuilder()
        .setCustomId("upload:files")
        .setMinValues(0)
        .setMaxValues(10)
        .setRequired(false);

    const urlInput = new TextInputBuilder()
        .setCustomId("upload:url")
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(4000)
        .setPlaceholder("https://example.com/image.png or <svg> markup");

    const licenseGroup = new CheckboxGroupBuilder()
        .setCustomId("upload:license")
        .setMinValues(0)
        .setMaxValues(1)
        .setRequired(false)
        .setOptions(LICENSES);

    const descriptionInput = new TextInputBuilder()
        .setCustomId("upload:description")
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setMaxLength(4000)
        .setPlaceholder("What is this file?");

    return new ModalBuilder()
        .setCustomId(`${UPLOAD_MODAL_PREFIX}${loadingMessageId || "0"}`)
        .setTitle("Upload files")
        .addLabelComponents(
            new LabelBuilder()
                .setLabel("Which wiki do you want to upload to?")
                .setDescription(WIKI_OPTION_DESCRIPTION)
                .setStringSelectMenuComponent(wikiSelect),
            new LabelBuilder()
                .setLabel("Upload your file here")
                .setDescription("Up to 10 files. Images, audio, video, and documents are supported.")
                .setFileUploadComponent(fileUpload),
            new LabelBuilder()
                .setLabel("...or upload an image URL")
                .setDescription("Use a direct link, or paste SVG markup, instead of uploading a file above.")
                .setTextInputComponent(urlInput),
            new LabelBuilder()
                .setLabel("Set a license")
                .setDescription(LICENSE_DESCRIPTION)
                .setCheckboxGroupComponent(licenseGroup),
            new LabelBuilder()
                .setLabel("Add a brief description")
                .setDescription(SUMMARY_DESCRIPTION)
                .setTextInputComponent(descriptionInput)
        );
}

// MODAL SUBMISSIONS

async function handleUploadModal(interaction) {
    if (interaction.guildId !== UPLOAD?.guildId) {
        return interaction.reply({
            content: "This form is not available in this server.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

    const loadingMessageId = interaction.customId.slice(UPLOAD_MODAL_PREFIX.length);
    const loadingMessage = loadingMessages.get(loadingMessageId) || null;
    loadingMessages.delete(loadingMessageId);

    try {
        const wikiKey = interaction.fields.getStringSelectValues("upload:wiki")[0];
        const wikiConfig = getServerWiki(UPLOAD?.guildId, wikiKey);
        if (!wikiConfig) throw new UploadError("Please choose a valid wiki.");
        // Membership is not enough: the wiki must still be enabled.
        if (!getEnabledWikiKeys(UPLOAD?.guildId).includes(wikiKey)) {
            throw new UploadError("That wiki is no longer enabled in this server.");
        }

        const uploadedFiles = interaction.fields.getUploadedFiles("upload:files") || new Map();
        const imageUrl = (interaction.fields.getTextInputValue("upload:url") || "").trim();

        if (uploadedFiles.size === 0 && !imageUrl) {
            throw new UploadError("Upload a file or provide an image URL.");
        }
        if (uploadedFiles.size > 0 && imageUrl) {
            throw new UploadError("Upload a file or provide an image URL, not both.");
        }

        const licenseValues = interaction.fields.getCheckboxGroup("upload:license") || [];
        const license = licenseValues.find(value => LICENSE_VALUES.has(value)) || "Unknown";

        const description = (interaction.fields.getTextInputValue("upload:description") || "").trim();

        const filenameRecord = uploadFilenames.get(loadingMessageId);
        uploadFilenames.delete(loadingMessageId);
        const customFilename = filenameRecord && filenameRecord.userId === interaction.user.id
            ? filenameRecord.filename
            : null;

        let files = [];
        if (uploadedFiles.size > 0) {
            let remaining = getMaxTotalBytes();
            for (const attachment of uploadedFiles.values()) {
                const file = await downloadAttachment(attachment, customFilename, remaining);
                remaining -= file.buffer.length;
                files.push(file);
            }
        } else if (isSvgMarkup(imageUrl)) {
            files.push(createSvgFileFromMarkup(imageUrl, customFilename));
        } else {
            files.push(await downloadUrl(imageUrl, customFilename));
        }

        const totalBytes = files.reduce((sum, file) => sum + file.buffer.length, 0);
        if (totalBytes > getMaxTotalBytes()) {
            throw new UploadError(`Those files total ${formatBytes(totalBytes)}. The upload limit is ${formatBytes(getMaxTotalBytes())}.`);
        }

        files = dedupeFilenames(files);

        // Now that the file names are known, show them on the public message.
        await loadingMessage?.edit({
            content: formatUploadingContent(interaction.user.username, files),
            allowedMentions: { parse: [], repliedUser: false }
        }).catch(() => {});

        const targetWikiKeys = getTargetWikiKeys(wikiKey);
        const missingCredentials = targetWikiKeys.filter(key => {
            const credentials = getCredentials(key);
            return !credentials.username || !credentials.password;
        });

        if (missingCredentials.length > 0) {
            throw new UploadError(
                `Upload credentials are missing for ${missingCredentials.map(key => getServerWiki(UPLOAD?.guildId, key)?.name || key).join(", ")}. ` +
                "Set WIKI_BOT_USERNAME and WIKI_BOT_PASSWORD (or per-wiki overrides) in the bot environment."
            );
        }

        const pending = {
            id: crypto.randomUUID(),
            userId: interaction.user.id,
            username: interaction.user.username,
            guildId: interaction.guildId,
            wikiKey,
            targetWikiKeys,
            // Bind the approval to the endpoints the requester previewed.
            targetEndpoints: Object.fromEntries(targetWikiKeys.map(key => [key, getServerWiki(UPLOAD?.guildId, key)?.apiEndpoint || null])),
            license,
            description,
            categories: [],
            modifications: [],
            files,
            editComment: `Requested by @${interaction.user.username} (${interaction.user.id})`,
            wikitext: buildFileWikitext(interaction.user, description, license),
            wikitextByWiki: {},
            createdAt: Date.now(),
            processing: false,
            timer: null,
            loadingMessage,
            fileExists: false,
            existingFileInfo: {}
        };

        const extra = await refreshPendingFileState(pending);
        storePending(pending);

        await interaction.editReply(await buildApprovalPayload(pending, extra));
    } catch (err) {
        console.error("Error preparing /upload:", err);
        const message = err instanceof UploadError
            ? err.message
            : "An error occurred while preparing the upload.";
        loadingMessage?.delete().catch(() => {});
        await interaction.editReply({
            content: message,
            components: [],
            allowedMentions: { parse: [], repliedUser: false }
        }).catch(() => {});
    }
}

async function getExistingFilePage(wikiKey, filename) {
    const wikiConfig = getServerWiki(UPLOAD?.guildId, wikiKey);
    if (!wikiConfig) return { exists: false, content: "" };

    try {
        const session = await getWikiSession(wikiKey, wikiConfig);
        const title = /^file:/i.test(filename) ? filename : `File:${filename}`;
        const data = await apiGet(wikiConfig.apiEndpoint, {
            action: "query",
            titles: title,
            prop: "revisions",
            rvprop: "content",
            rvslots: "main",
            redirects: 1
        }, session.jar);

        const pages = data.query?.pages || {};
        for (const page of Object.values(pages)) {
            if (page.missing !== undefined) return { exists: false, content: "" };
            const content = page.revisions?.[0]?.slots?.main?.["*"] ?? page.revisions?.[0]?.["*"] ?? "";
            return { exists: true, content };
        }
        return { exists: false, content: "" };
    } catch (err) {
        console.warn(`Could not check whether ${filename} exists on ${wikiConfig.name}:`, err.message);
        return { exists: false, content: "" };
    }
}

function extractCategories(content) {
    const categories = new Set();
    for (const line of String(content || "").split(/\r?\n/)) {
        const match = line.match(/^\s*\[\[Category:[^\]]*\]\]\s*$/i);
        if (match) categories.add(match[0].trim());
    }
    return [...categories];
}

/**
 * Re-checks whether the pending files already exist on the target wikis and
 * rebuilds the wikitext for each wiki (keeping the categories of existing
 * file pages). Updates the pending record in place and returns the preview
 * extras.
 */
async function refreshPendingFileState(pending) {
    const existingFileInfo = {};
    for (const targetWikiKey of pending.targetWikiKeys) {
        existingFileInfo[targetWikiKey] = {};
        for (const file of pending.files) {
            const existing = await getExistingFilePage(targetWikiKey, file.filename);
            if (existing.exists) {
                existingFileInfo[targetWikiKey][file.filename] = existing.content;
            }
        }
    }

    const fileExists = pending.targetWikiKeys.some(key => Object.keys(existingFileInfo[key] || {}).length > 0);

    // When overwriting an existing file, keep its category lines and add the
    // categories the requester asked for.
    const wikitextByWiki = {};
    for (const targetWikiKey of pending.targetWikiKeys) {
        const categories = new Set();
        for (const content of Object.values(existingFileInfo[targetWikiKey] || {})) {
            for (const category of extractCategories(content)) categories.add(category);
        }
        for (const category of pending.categories || []) {
            categories.add(`[[Category:${category}]]`);
        }
        wikitextByWiki[targetWikiKey] = buildFileWikitext(
            { username: pending.username, id: pending.userId },
            pending.description,
            pending.license,
            [...categories]
        );
    }

    pending.existingFileInfo = existingFileInfo;
    pending.fileExists = fileExists;
    pending.wikitextByWiki = wikitextByWiki;

    // Check each file name against MediaWiki:Titleblacklist on every target
    // wiki. A blocked name disables "Approve upload" in the preview.
    const blacklistedFiles = new Set();
    for (const targetWikiKey of pending.targetWikiKeys) {
        for (const file of pending.files) {
            const title = /^file:/i.test(file.filename) ? file.filename : `File:${file.filename}`;
            if (await isTitleBlacklisted(targetWikiKey, title)) {
                blacklistedFiles.add(file.filename);
            }
        }
    }
    pending.blacklistedFiles = blacklistedFiles;

    return { fileExists, existingFileInfo };
}

async function handleModificationsModal(interaction) {
    const pendingId = interaction.customId.slice(MODIFICATIONS_MODAL_PREFIX.length);
    const pending = pendingUploads.get(pendingId);

    if (!pending) {
        return interaction.reply({
            content: "This upload request has expired. Run /upload again.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    if (!canManagePending(interaction, pending)) {
        return interaction.reply({
            content: "Only the user who requested this upload can change its options.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    const values = interaction.fields.getStringSelectValues("upload:mods") || [];
    pending.modifications = values.filter(value => MODIFICATION_VALUES.has(value));

    try {
        await interaction.update(await buildApprovalPayload(pending, { fileExists: pending.fileExists, existingFileInfo: pending.existingFileInfo }));
    } catch (err) {
        console.error("Failed to refresh upload preview after modifications:", err);
        await interaction.reply({
            content: "Saved your image modifications, but could not refresh the preview. You can still approve the upload.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }
}

async function handleModsSelect(interaction) {
    const pendingId = interaction.customId.split(":")[2];
    const pending = pendingUploads.get(pendingId);

    if (!pending) {
        return interaction.reply({
            content: "This upload request has expired. Run /upload again.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    if (!canManagePending(interaction, pending)) {
        return interaction.reply({
            content: "Only the user who requested this upload can change its options.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    pending.modifications = (interaction.values || []).filter(value => MODIFICATION_VALUES.has(value));

    try {
        await interaction.update(await buildApprovalPayload(
            pending,
            { fileExists: pending.fileExists, existingFileInfo: pending.existingFileInfo }
        ));
    } catch (err) {
        console.error("Failed to refresh upload preview after modifications:", err);
    }
}

// RENAME

function buildRenameModal(pending) {
    const isSingleFile = pending.files.length === 1;
    const nameInput = new TextInputBuilder()
        .setCustomId("upload:rename")
        .setStyle(isSingleFile ? TextInputStyle.Short : TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(4000)
        .setValue(pending.files.map(file => file.filename).join("\n"));

    return new ModalBuilder()
        .setCustomId(`${RENAME_MODAL_PREFIX}${pending.id}`)
        .setTitle("Rename file")
        .addLabelComponents(
            new LabelBuilder()
                .setLabel("File name")
                .setDescription(isSingleFile
                    ? "'File:' is optional; the extension is kept if omitted."
                    : "One file name per line. 'File:' is optional; the extension is kept if omitted.")
                .setTextInputComponent(nameInput)
        );
}

async function handleRenameModal(interaction) {
    const pendingId = interaction.customId.slice(RENAME_MODAL_PREFIX.length);
    const pending = pendingUploads.get(pendingId);

    if (!pending) {
        return interaction.reply({
            content: "This upload request has expired. Run /upload again.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    if (!canManagePending(interaction, pending)) {
        return interaction.reply({
            content: "Only the user who requested this upload can rename its files.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    const raw = interaction.fields.getTextInputValue("upload:rename") || "";
    const renamed = renameFiles(pending.files, raw);

    if (!renamed) {
        return interaction.reply({
            content: "Enter at least one file name.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    pending.files = renamed;

    await interaction.deferUpdate().catch(() => {});

    try {
        const extra = await refreshPendingFileState(pending);
        await interaction.editReply(await buildApprovalPayload(pending, extra));
    } catch (err) {
        console.error("Failed to refresh the preview after renaming:", err);
        await interaction.editReply(buildNoticePayload("Renamed the files, but could not refresh the preview. You can still approve the upload.")).catch(() => {});
    }
}

/**
 * Applies user-provided names (one per line) to the files. Returns null when
 * no names were provided. A `File:` prefix is stripped, and the original
 * extension is kept when the new name has none.
 */
function renameFiles(files, raw) {
    const names = String(raw || "").split(/\r?\n/).map(name => name.trim()).filter(Boolean);
    if (names.length === 0) return null;

    return dedupeFilenames(files.map((file, index) => {
        let name = (names[index] ?? names[names.length - 1]).replace(/^file:/i, "").trim();
        if (!path.extname(name)) {
            const extension = path.extname(file.filename);
            if (extension) name += extension;
        }
        return { ...file, filename: sanitizeFilename(name, file.mime) };
    }));
}

// CATEGORIES

function buildCategoriesModal(pending) {
    const categoriesInput = new TextInputBuilder()
        .setCustomId("upload:categories")
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(1000)
        .setPlaceholder("A, B, C")
        .setValue((pending.categories || []).join(", "));

    return new ModalBuilder()
        .setCustomId(`${CATEGORIES_MODAL_PREFIX}${pending.id}`)
        .setTitle("Add categories")
        .addLabelComponents(
            new LabelBuilder()
                .setLabel("Categories")
                .setDescription("Comma-separated, e.g. A, B, C → [[Category:A]] [[Category:B]] [[Category:C]]")
                .setTextInputComponent(categoriesInput)
        );
}

async function handleCategoriesModal(interaction) {
    const pendingId = interaction.customId.slice(CATEGORIES_MODAL_PREFIX.length);
    const pending = pendingUploads.get(pendingId);

    if (!pending) {
        return interaction.reply({
            content: "This upload request has expired. Run /upload again.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    if (!canManagePending(interaction, pending)) {
        return interaction.reply({
            content: "Only the user who requested this upload can change its categories.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    const raw = interaction.fields.getTextInputValue("upload:categories") || "";
    pending.categories = parseCategories(raw);

    await interaction.deferUpdate().catch(() => {});

    try {
        const extra = await refreshPendingFileState(pending);
        await interaction.editReply(await buildApprovalPayload(pending, extra));
    } catch (err) {
        console.error("Failed to refresh the preview after changing categories:", err);
        await interaction.editReply(buildNoticePayload("Saved the categories, but could not refresh the preview. You can still approve the upload.")).catch(() => {});
    }
}

/**
 * Parses "A, B, C" into ["A", "B", "C"]. Accepts values pasted as
 * "[[Category:A]]" too, and removes duplicates case-insensitively.
 */
function parseCategories(raw) {
    const seen = new Set();
    const categories = [];
    for (const part of String(raw || "").split(",")) {
        const name = part
            .trim()
            .replace(/^\[\[?\s*/i, "")
            .replace(/^category\s*:\s*/i, "")
            .replace(/\]\]?$/, "")
            .trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        categories.push(name);
    }
    return categories;
}

// APPROVAL BUTTONS

async function handleUploadButton(interaction) {
    if (interaction.guildId !== UPLOAD?.guildId) {
        return interaction.reply({
            content: "This upload is not available in this server.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    const [, action, pendingId] = interaction.customId.split(":");
    const pending = pendingUploads.get(pendingId);

    if (!pending) {
        return interaction.reply({
            content: "This upload request has expired. Run /upload again.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    if (!canManagePending(interaction, pending)) {
        return interaction.reply({
            content: "Only the user who requested this upload can approve or cancel it.",
            flags: MessageFlags.Ephemeral
        }).catch(() => {});
    }

    if (action === "mods") {
        try {
            await interaction.showModal(buildModificationsModal(pending));
        } catch (err) {
            console.error("Failed to open modifications modal:", err);
            await interaction.reply({
                content: "Could not open the image modifications form. Please try again.",
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }
        return;
    }

    if (action === "rename") {
        try {
            await interaction.showModal(buildRenameModal(pending));
        } catch (err) {
            console.error("Failed to open rename modal:", err);
            await interaction.reply({
                content: "Could not open the rename form. Please try again.",
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }
        return;
    }

    if (action === "categories") {
        try {
            await interaction.showModal(buildCategoriesModal(pending));
        } catch (err) {
            console.error("Failed to open categories modal:", err);
            await interaction.reply({
                content: "Could not open the categories form. Please try again.",
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }
        return;
    }

    if (action === "deny") {
        pending.loadingMessage?.delete().catch(() => {});
        clearPending(pendingId);
        return interaction.update(buildNoticePayload("Upload cancelled.")).catch(() => {});
    }

    if (action === "approve") {
        if (pending.processing) {
            return interaction.reply({
                content: "This upload is already being processed.",
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }

        if (pending.blacklistedFiles?.size > 0) {
            return interaction.reply({
                content: "One or more file names are blocked by MediaWiki:Titleblacklist. Rename them first, then approve.",
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }

        // The wiki may have been disabled or removed since the preview.
        const catalogue = getServerWikis(UPLOAD?.guildId);
        const enabled = getEnabledWikiKeys(UPLOAD?.guildId);
        const unavailable = pending.targetWikiKeys.filter(key => !catalogue[key] || !enabled.includes(key));
        if (unavailable.length > 0) {
            return interaction.reply({
                content: `Cannot upload: ${unavailable.map(key => `\`${key}\``).join(", ")} is no longer available in this server. Run /upload again.`,
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }

        // Or its endpoint changed, so the preview no longer shows the target.
        const changed = pending.targetWikiKeys.filter(key =>
            pending.targetEndpoints && pending.targetEndpoints[key] !== undefined &&
            catalogue[key].apiEndpoint !== pending.targetEndpoints[key]
        );
        if (changed.length > 0) {
            return interaction.reply({
                content: `Cannot upload: ${changed.map(key => `\`${catalogue[key].name || key}\``).join(", ")} changed since the preview. Run /upload again.`,
                flags: MessageFlags.Ephemeral
            }).catch(() => {});
        }

        // Freeze the approved configuration for the upload worker.
        pending.approvedWikis = Object.fromEntries(
            pending.targetWikiKeys
                .map(key => [key, catalogue[key]])
                .filter(([, wiki]) => wiki)
        );
        pending.processing = true;
        clearPending(pendingId);

        await interaction.deferUpdate().catch(() => {});
        await interaction.editReply(buildNoticePayload(
            `Uploading ${pending.files.length} file${pending.files.length === 1 ? "" : "s"} to ${pending.targetWikiKeys.length} wiki${pending.targetWikiKeys.length === 1 ? "" : "s"}...`
        )).catch(() => {});

        // Show progress on the public message too (also picks up renames).
        await pending.loadingMessage?.edit({
            content: formatUploadingContent(pending.username, pending.files),
            allowedMentions: { parse: [], repliedUser: false }
        }).catch(() => {});

        try {
            const results = await processAndUpload(pending);
            await sendUploadResults(interaction, pending, results);
        } catch (err) {
            console.error("Unexpected error while uploading:", err);
            await pending.loadingMessage?.edit({
                content: "upload failed. check the bot logs.",
                allowedMentions: { parse: [], repliedUser: false }
            }).catch(() => {});
            await interaction.editReply(buildNoticePayload("An unexpected error occurred while uploading. Check the bot logs for details.")).catch(() => {});
        }
        return;
    }

    return interaction.reply({
        content: "Unknown upload action.",
        flags: MessageFlags.Ephemeral
    }).catch(() => {});
}

function buildModificationsModal(pending) {
    const selectMenu = new StringSelectMenuBuilder()
        .setCustomId("upload:mods")
        .setPlaceholder("Choose modifications")
        .setMinValues(0)
        .setMaxValues(MODIFICATIONS.length)
        .setRequired(false)
        .addOptions(MODIFICATIONS.map(option => ({
            label: option.label,
            value: option.value,
            default: pending.modifications.includes(option.value)
        })));

    return new ModalBuilder()
        .setCustomId(`${MODIFICATIONS_MODAL_PREFIX}${pending.id}`)
        .setTitle("Image modifications")
        .addLabelComponents(
            new LabelBuilder()
                .setLabel("Other modifications")
                .setDescription("Optional image changes applied before upload.")
                .setStringSelectMenuComponent(selectMenu)
        );
}

async function buildApprovalPayload(pending, extra = {}) {
    const { fileExists = false, existingFileInfo = {} } = extra;
    const fileLines = pending.files.map((file, index) => {
        const kind = isImageFile(file) ? "" : " (non-image)";
        return `${index + 1}. \`${file.filename}\` — ${formatBytes(file.buffer.length)}${kind}`;
    });

    const modifications = pending.modifications.length > 0
        ? pending.modifications.map(value => MODIFICATION_LABELS.get(value) || value).join(", ")
        : "None";

    const description = pending.description
        ? truncateText(pending.description, 1000)
        : "_None_";

    const categories = pending.categories && pending.categories.length > 0
        ? pending.categories.join(", ")
        : "None";

    const lines = [
        "## Upload preview",
        "**Files:**",
        ...fileLines,
        "",
        `**License:** ${pending.license}`,
        `**Categories:** ${categories}`,
        `**Other modifications:** ${modifications}`,
        "",
        "**Summary:**",
        description
    ];

    if (fileExists) {
        lines.push("-# ⚠️ A file with this name already exists on this wiki. Its description will be overridden and its categories kept.");
    }

    const isBlocked = Boolean(pending.blacklistedFiles?.size);
    if (isBlocked) {
        lines.push("-# ⛔ One or more file names are blocked by MediaWiki:Titleblacklist. Rename them before approving.");
    }

    // Only offer modifications when at least one file can actually be edited
    // (GIFs, videos, audio and other non-image files are uploaded unchanged).
    const canModify = Boolean(sharp) && pending.files.some(isModifiableFile);

    if (canModify) {
        lines.push("-# Use **Image modifications** to change optional edits, then press **Approve upload**.");
    } else {
        lines.push("-# Press **Approve upload** to upload.");
    }

    // Build a Components v2 container: text display, media gallery, and action row.
    const container = new ContainerBuilder();

    const textContent = truncateText(lines.join("\n"), 1900);
    const textDisplay = new TextDisplayBuilder().setContent(textContent);
    container.addTextDisplayComponents(textDisplay);

    // Preview the files. SVGs are rasterized to transparent WEBPs, and any
    // selected modifications are applied before rendering.
    const preview = await buildPreviewAttachments(pending);
    const previewFiles = preview.files;
    const galleryUrls = [];
    pending.files.forEach((file, index) => {
        if (!isImageFile(file)) return;
        const previewUrl = preview.urlByFileIndex.get(index);
        if (previewUrl) {
            galleryUrls.push(previewUrl);
        } else if (file.url) {
            galleryUrls.push(file.url);
        }
    });
    if (galleryUrls.length > 0) {
        const mediaGallery = new MediaGalleryBuilder();
        for (const url of galleryUrls) {
            mediaGallery.addItems(new MediaGalleryItemBuilder().setURL(url));
        }
        container.addMediaGalleryComponents(mediaGallery);
    }

    // Only offer modifications when at least one file can actually be edited
    // (GIFs, videos, audio and other non-image files are uploaded unchanged).
    if (canModify) {
        const modsSelect = new StringSelectMenuBuilder()
            .setCustomId(`upload:mods:${pending.id}`)
            .setPlaceholder("Image modifications")
            .setMinValues(0)
            .setMaxValues(MODIFICATIONS.length)
            .setRequired(false)
            .addOptions(MODIFICATIONS.map(option => ({
                label: option.label,
                value: option.value,
                default: pending.modifications.includes(option.value)
            })));

        container.addActionRowComponents(new ActionRowBuilder().addComponents(modsSelect));
    }

    const buttonsRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`upload:approve:${pending.id}`)
            .setLabel("Approve upload")
            .setStyle(ButtonStyle.Success)
            .setDisabled(isBlocked),
        new ButtonBuilder()
            .setCustomId(`upload:rename:${pending.id}`)
            .setLabel("Rename file")
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(`upload:categories:${pending.id}`)
            .setLabel("Add categories")
            .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
            .setCustomId(`upload:deny:${pending.id}`)
            .setLabel("Cancel")
            .setStyle(ButtonStyle.Danger)
    );
    container.addActionRowComponents(buttonsRow);

    const payload = {
        components: [container],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [], repliedUser: false }
    };
    if (previewFiles.length > 0) {
        payload.files = previewFiles;
        payload.attachments = [];
    }
    return payload;
}

async function buildPreviewAttachments(pending) {
    const files = [];
    const urlByFileIndex = new Map();
    if (!sharp) return { files, urlByFileIndex };

    for (let index = 0; index < pending.files.length; index++) {
        const file = pending.files[index];
        // GIFs keep their CDN URL so their animation still plays.
        if (!isImageFile(file) || isGifFile(file)) continue;

        try {
            const fromSvg = isSvgFile(file);
            // Rasterize SVGs at a higher density so the preview is crisp.
            const baseBuffer = fromSvg
                ? await sharp(file.buffer, { density: 192 }).png().toBuffer()
                : file.buffer;
            const working = { ...file, buffer: baseBuffer, mime: fromSvg ? "image/png" : file.mime };

            const output = pending.modifications.length
                ? await applyModifications(working, pending.modifications)
                : working;

            let buffer = output.buffer;
            let extension = path.extname(output.filename).toLowerCase() || ".png";
            if (fromSvg) {
                // SVGs preview as WEBP with a transparent background.
                buffer = await sharp(output.buffer).webp().toBuffer();
                extension = ".webp";
            }

            const name = `preview-${Date.now()}-${files.length + 1}${extension}`;
            files.push({ attachment: buffer, name });
            urlByFileIndex.set(index, `attachment://${name}`);
        } catch (err) {
            console.warn("Could not build a file preview:", err.message);
        }
    }
    return { files, urlByFileIndex };
}

// WIKITEXT

function buildFileWikitext(user, description, license, categories = []) {
    const requestedBy = `@${user.username} (${user.id})`;
    const notice = `This file was uploaded by <code>${requestedBy}</code> from the [https://dsc.gg/doorswiki Official DOORS Wiki Discord server]. If this file violates our [https://doorsgame.wiki/m/DAn Rules], please join the server and report it to us, or mark for deletion via {{T|Delete}}`;
    const summaryLines = ["== Summary ==", notice];

    if (description) {
        summaryLines.push("", description);
    }

    const wikitext = `${summaryLines.join("\n")}\n\n== Licensing ==\n{{License|${license}}}`;
    if (categories.length === 0) return wikitext;
    return `${wikitext}\n\n${categories.join("\n")}`;
}

// FILE PREPARATION

async function downloadAttachment(attachment, customFilename, budget = getMaxTotalBytes()) {
    if (!attachment?.url) {
        throw new UploadError("Discord did not provide a download URL for one of the uploaded files.");
    }

    const declaredSize = Number(attachment.size);
    if (Number.isFinite(declaredSize) && declaredSize > getMaxFileBytes()) {
        throw new UploadError(`\`${attachment.name || "file"}\` is ${formatBytes(declaredSize)}. The per-file limit is ${formatBytes(getMaxFileBytes())}.`);
    }
    if (Number.isFinite(declaredSize) && declaredSize > budget) {
        throw new UploadError(`\`${attachment.name || "file"}\` is ${formatBytes(declaredSize)}, but only ${formatBytes(budget)} is left of the upload limit.`);
    }

    const buffer = await downloadToBuffer(attachment.url, Math.min(getMaxFileBytes(), budget), attachment.name || "file");
    const mime = normalizeMime(attachment.contentType) || inferMimeFromFilename(attachment.name);
    const effectiveFilename = customFilename || (attachment.name || filenameFromUrl(attachment.url));

    return {
        filename: sanitizeFilename(effectiveFilename, mime),
        mime,
        buffer,
        source: "discord",
        url: attachment.url
    };
}

async function downloadUrl(rawUrl, customFilename) {
    let url;
    try {
        url = new URL(rawUrl);
    } catch (err) {
        throw new UploadError("That image URL is not valid.");
    }

    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new UploadError("The image URL must start with http:// or https://.");
    }

    const res = await fetch(url.toString(), {
        headers: { "User-Agent": getBotUserAgent() }
    });

    if (!res.ok) {
        throw new UploadError(`Could not download that URL (HTTP ${res.status}).`);
    }

    const length = Number(res.headers.get("content-length"));
    if (Number.isFinite(length) && length > getMaxFileBytes()) {
        throw new UploadError(`That file is ${formatBytes(length)}. The per-file limit is ${formatBytes(getMaxFileBytes())}.`);
    }

    const mime = normalizeMime(res.headers.get("content-type")) || inferMimeFromFilename(url.pathname);
    const effectiveFilename = customFilename || filenameFromUrl(url.toString(), res.headers.get("content-disposition"));

    const buffer = await readResponseBuffer(res, getMaxFileBytes(), url.pathname);

    return {
        filename: sanitizeFilename(effectiveFilename, mime),
        mime,
        buffer,
        sourceUrl: url.toString(),
        url: url.toString()
    };
}

async function downloadToBuffer(url, maxBytes, label) {
    const res = await fetch(url, {
        headers: { "User-Agent": getBotUserAgent() },
        signal: transferSignal()
    });

    if (!res.ok) {
        throw new UploadError(`Could not download \`${label}\` (HTTP ${res.status}).`);
    }

    const length = Number(res.headers.get("content-length"));
    if (Number.isFinite(length) && length > maxBytes) {
        throw new UploadError(`\`${label}\` is ${formatBytes(length)}. The per-file limit is ${formatBytes(maxBytes)}.`);
    }

    return readResponseBuffer(res, maxBytes, label);
}

async function readResponseBuffer(res, maxBytes, label) {
    const chunks = [];
    let total = 0;

    for await (const chunk of res.body) {
        total += chunk.length;
        if (total > maxBytes) {
            throw new UploadError(`\`${label}\` is larger than the ${formatBytes(maxBytes)} per-file limit.`);
        }
        chunks.push(Buffer.from(chunk));
    }

    if (total === 0) {
        throw new UploadError(`\`${label}\` was empty.`);
    }

    return Buffer.concat(chunks);
}

function sanitizeFilename(name, mime) {
    let filename = String(name || "").split(/[\\/]/).pop() || "";
    filename = filename
        .replace(/[#<>[\]|{}:]/g, "_")
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .replace(/[. ]+$/g, "");

    if (!filename) filename = "upload";

    let extension = path.extname(filename).toLowerCase();
    if (!extension) {
        const guessedExtension = MIME_EXTENSIONS[normalizeMime(mime)];
        if (guessedExtension) {
            filename += guessedExtension;
            extension = guessedExtension;
        }
    }

    const maxLength = 240;
    if (filename.length > maxLength) {
        const suffix = path.extname(filename);
        filename = filename.slice(0, maxLength - suffix.length) + suffix;
    }

    return filename;
}

function filenameFromUrl(rawUrl, contentDisposition) {
    const dispositionMatch = String(contentDisposition).match(/filename\s*=\s*(?:UTF-8''|"?([^";]+)"?)/i);
    if (dispositionMatch) {
        try {
            const fromHeader = decodeURIComponent(dispositionMatch[1].replace(/"/g, "").trim());
            if (fromHeader) return fromHeader;
        } catch (err) {
            // Fall through to the URL path.
        }
    }

    try {
        const url = new URL(rawUrl);
        const segment = url.pathname.split("/").filter(Boolean).pop() || "";
        return decodeURIComponent(segment) || "upload";
    } catch (err) {
        return "upload";
    }
}

function normalizeMime(mime) {
    return String(mime || "").split(";")[0].trim().toLowerCase();
}

function inferMimeFromFilename(filename) {
    const extension = path.extname(String(filename || "")).toLowerCase();
    return EXTENSION_MIMES[extension] || "application/octet-stream";
}

function isImageFile(file) {
    return normalizeMime(file.mime).startsWith("image/")
        || IMAGE_EXTENSIONS.has(path.extname(file.filename).toLowerCase());
}

function isSvgFile(file) {
    return normalizeMime(file.mime) === "image/svg+xml"
        || path.extname(file.filename).toLowerCase() === ".svg";
}

function isGifFile(file) {
    return normalizeMime(file.mime) === "image/gif"
        || path.extname(file.filename).toLowerCase() === ".gif";
}

function isSvgMarkup(value) {
    return /<svg[\s>]/i.test(String(value || "").slice(0, 500));
}

/**
 * Formats SVG markup with indentation. The URL field is single-line, so the
 * markup arrives on one line and is expanded here before it is uploaded.
 */
function formatSvg(markup) {
    const input = String(markup || "").replace(/\r\n?/g, "\n").trim();
    if (!input) return "";

    // Split into tags and text, respecting quoted attribute values.
    const tokens = [];
    let text = "";
    let i = 0;
    while (i < input.length) {
        const lt = input.indexOf("<", i);
        if (lt === -1) {
            text += input.slice(i);
            break;
        }
        if (lt > i) text += input.slice(i, lt);

        let j = lt + 1;
        let quote = null;
        while (j < input.length) {
            const char = input[j];
            if (quote) {
                if (char === quote) quote = null;
            } else if (char === '"' || char === "'") {
                quote = char;
            } else if (char === ">") {
                break;
            }
            j++;
        }
        if (j >= input.length) {
            text += input.slice(lt);
            break;
        }

        if (text.trim()) tokens.push(text.trim());
        text = "";
        tokens.push(input.slice(lt, j + 1));
        i = j + 1;
    }
    if (text.trim()) tokens.push(text.trim());

    const lines = [];
    let depth = 0;
    for (const token of tokens) {
        if (/^<\//.test(token)) {
            depth = Math.max(0, depth - 1);
            lines.push("    ".repeat(depth) + token);
        } else if (/^<[!?]/.test(token) || /\/>$/.test(token)) {
            lines.push("    ".repeat(depth) + token);
        } else if (/^</.test(token)) {
            lines.push("    ".repeat(depth) + token);
            depth++;
        } else {
            lines.push("    ".repeat(depth) + token);
        }
    }

    return lines.join("\n") + "\n";
}

/**
 * Turns pasted SVG markup from the URL field into an uploadable SVG file.
 */
function createSvgFileFromMarkup(markup, customFilename) {
    const formatted = formatSvg(markup);
    if (!/^\s*<svg[\s>]/i.test(formatted)) {
        throw new UploadError("That does not look like a valid SVG.");
    }

    const base = String(customFilename || "upload").replace(/^file:/i, "").replace(/\.[^./\\]*$/, "") || "upload";
    return {
        filename: sanitizeFilename(`${base}.svg`, "image/svg+xml"),
        mime: "image/svg+xml",
        buffer: Buffer.from(formatted, "utf8"),
        source: "svg"
    };
}

/**
 * Whether image modifications can be offered for this file. SVGs are
 * excluded, as are GIFs (animated), videos, audio and non-media files.
 */
function isModifiableFile(file) {
    if (isSvgFile(file)) return false;
    const mime = normalizeMime(file.mime);
    const extension = path.extname(file.filename).toLowerCase();
    if (mime === "image/gif" || extension === ".gif") return false;
    if (mime.startsWith("video/") || mime.startsWith("audio/")) return false;
    return isImageFile(file);
}

function getTargetWikiKeys(wikiKey) {
    return [wikiKey];
}

// MEDIAWIKI CLIENT

const IMAGE_EXTENSIONS = new Set([
    ".avif", ".bmp", ".gif", ".heic", ".ico", ".jpeg", ".jpg",
    ".png", ".svg", ".tif", ".tiff", ".webp"
]);

const MIME_EXTENSIONS = {
    "image/avif": ".avif", "image/bmp": ".bmp", "image/gif": ".gif",
    "image/heic": ".heic", "image/jpeg": ".jpg", "image/png": ".png",
    "image/svg+xml": ".svg", "image/tiff": ".tiff", "image/webp": ".webp",
    "audio/flac": ".flac", "audio/mpeg": ".mp3", "audio/mp3": ".mp3",
    "audio/ogg": ".ogg", "audio/wav": ".wav", "audio/webm": ".weba",
    "video/mp4": ".mp4", "video/ogg": ".ogv", "video/webm": ".webm",
    "application/pdf": ".pdf"
};

const EXTENSION_MIMES = {
    ".avif": "image/avif", ".bmp": "image/bmp", ".gif": "image/gif",
    ".heic": "image/heic", ".ico": "image/x-icon", ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml",
    ".tif": "image/tiff", ".tiff": "image/tiff", ".webp": "image/webp",
    ".flac": "audio/flac", ".mp3": "audio/mpeg", ".ogg": "audio/ogg",
    ".wav": "audio/wav", ".weba": "audio/webm", ".mp4": "video/mp4",
    ".ogv": "video/ogg", ".webm": "video/webm", ".pdf": "application/pdf"
};

class CookieJar {
    constructor() { this.cookies = new Map(); }
    update(response) {
        let setCookies = [];
        if (typeof response.headers.getSetCookie === "function") {
            setCookies = response.headers.getSetCookie();
        } else if (typeof response.headers.raw === "function") {
            setCookies = response.headers.raw()["set-cookie"] || [];
        } else {
            const value = response.headers.get("set-cookie");
            if (value) setCookies = [value];
        }
        for (const cookie of setCookies) {
            const pair = cookie.split(";")[0];
            const separator = pair.indexOf("=");
            if (separator === -1) continue;
            const name = pair.slice(0, separator).trim();
            const value = pair.slice(separator + 1).trim();
            if (!name) continue;
            if (/max-age=0/i.test(cookie) || /expires=thu, 01 jan 1970/i.test(cookie)) {
                this.cookies.delete(name);
            } else {
                this.cookies.set(name, value);
            }
        }
    }
    get header() {
        return [...this.cookies.entries()].map(([n, v]) => `${n}=${v}`).join("; ");
    }
}

function getCredentials(wikiKey) {
    const suffix = String(wikiKey || "").toUpperCase().replace(/[^A-Z0-9]/g, "_");
    // Credentials can be shared for the whole upload server with its ID as suffix.
    const guildSuffix = String(UPLOAD?.guildId || "").replace(/[^A-Z0-9]/g, "_");
    // Custom wikis must have their own credential pair; the global one is only
    // for the deployment's built-in wikis.
    const isCustom = Boolean(getCustomWikis(UPLOAD?.guildId)?.[wikiKey]);

    // Username and password always come from the same tier. An incomplete tier
    // is skipped and the next one is tried. The server-ID pair is an explicit
    // per-server binding, while the global pair is only for the deployment's
    // own wikis, never for custom endpoints.
    const tiers = [
        [`WIKI_BOT_USERNAME_${suffix}`, `WIKI_BOT_PASSWORD_${suffix}`]
    ];
    if (guildSuffix) tiers.push([`WIKI_BOT_USERNAME_${guildSuffix}`, `WIKI_BOT_PASSWORD_${guildSuffix}`]);
    if (!isCustom) tiers.push(["WIKI_BOT_USERNAME", "WIKI_BOT_PASSWORD"]);

    for (const [userVar, passVar] of tiers) {
        const username = process.env[userVar];
        const password = process.env[passVar];
        if (username && password) return { username, password };
    }
    return { username: "", password: "" };
}

function hasAnyUploadCredentials() {
    return Object.keys(getServerWikis(UPLOAD?.guildId)).some(wikiKey => {
        const credentials = getCredentials(wikiKey);
        return Boolean(credentials.username && credentials.password);
    });
}

function apiHeaders(jar) {
    const headers = { "User-Agent": getBotUserAgent() };
    if (jar?.header) headers.Cookie = jar.header;
    return headers;
}

async function apiGet(endpoint, params, jar) {
    const query = new URLSearchParams({ ...params, format: "json" });
    const res = await fetch(`${endpoint}?${query.toString()}`, { headers: apiHeaders(jar) });
    jar.update(res);
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    await assertJsonResponse(res);
    return res.json();
}

async function apiPostForm(endpoint, params, jar) {
    const res = await fetch(endpoint, {
        method: "POST",
        headers: {
            ...apiHeaders(jar),
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"
        },
        body: new URLSearchParams({ ...params, format: "json" }).toString()
    });
    jar.update(res);
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    await assertJsonResponse(res);
    return res.json();
}

async function loginToWiki(wikiKey, wikiConfig) {
    const credentials = getCredentials(wikiKey);
    if (!credentials.username || !credentials.password) {
        throw new UploadError(`Upload credentials are missing for ${wikiConfig.name}.`);
    }
    // Credentials and cookies must never travel over plain HTTP.
    try {
        if (new URL(wikiConfig.apiEndpoint).protocol !== "https:") {
            throw new UploadError(`Logging in to ${wikiConfig.name} is only allowed over HTTPS.`);
        }
    } catch {
        throw new UploadError(`The API endpoint of ${wikiConfig.name} is not a valid HTTPS URL.`);
    }
    const jar = new CookieJar();
    const tokenData = await apiGet(wikiConfig.apiEndpoint, { action: "query", meta: "tokens", type: "login" }, jar);
    const loginToken = tokenData.query?.tokens?.logintoken;
    if (!loginToken) throw new UploadError(`Could not start a login session on ${wikiConfig.name}.`);
    const loginData = await apiPostForm(wikiConfig.apiEndpoint, { action: "login", lgname: credentials.username, lgpassword: credentials.password, lgtoken: loginToken }, jar);
    if (loginData.login?.result !== "Success") {
        throw new UploadError(`Login failed on ${wikiConfig.name}: ${loginData.login?.reason || loginData.login?.result || "unknown error"}`);
    }
    const csrfData = await apiGet(wikiConfig.apiEndpoint, { action: "query", meta: "tokens", type: "csrf" }, jar);
    const csrfToken = csrfData.query?.tokens?.csrftoken;
    if (!csrfToken || csrfToken === "+\\") throw new UploadError(`Could not get an upload token on ${wikiConfig.name}.`);
    return { jar, csrfToken, createdAt: Date.now() };
}

function getSessionTtlMs() {
    return getUploadConfig().sessionTtlMs ?? 10 * 60 * 1000;
}
const TITLEBLACKLIST_TTL_MS = 10 * 60 * 1000;

async function getWikiSession(wikiKey, wikiConfig, force = false) {
    // Sessions are scoped to the endpoint they were created for, so changing a
    // wiki's API endpoint never reuses an old login.
    const cacheKey = `${wikiKey}@${wikiConfig?.apiEndpoint || ""}`;
    const cached = sessionCache.get(cacheKey);
    if (!force && cached && Date.now() - cached.createdAt < getSessionTtlMs()) {
        return cached;
    }
    const session = await loginToWiki(wikiKey, wikiConfig);
    sessionCache.set(cacheKey, session);
    return session;
}

/**
 * Parses MediaWiki:Titleblacklist (and whitelist) text into RegExp objects.
 * Each non-comment line is a rule; rules may be wrapped in /.../ with flags.
 */
function parseTitleBlacklistLines(text) {
    const regexes = [];
    for (const line of String(text || "").split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        let pattern = trimmed;
        let flags = "";
        if (pattern.startsWith("/") && pattern.length > 1) {
            const lastSlash = pattern.lastIndexOf("/");
            if (lastSlash > 0) {
                flags = pattern.slice(lastSlash + 1);
                pattern = pattern.slice(1, lastSlash);
            }
        }
        try {
            regexes.push(new RegExp(pattern, flags));
        } catch (err) {
            console.warn("Invalid titleblacklist rule:", trimmed, err.message);
        }
    }
    return regexes;
}

/**
 * Fetches MediaWiki:Titleblacklist and MediaWiki:Titleblacklistwhitelist for a
 * wiki, cached per wiki key. Fails open (empty lists) on error.
 */
async function fetchTitleBlacklist(wikiKey) {
    const wikiConfig = getServerWiki(UPLOAD?.guildId, wikiKey);
    if (!wikiConfig) return { blacklist: [], whitelist: [] };

    const now = Date.now();
    // Cached per endpoint, so a replaced wiki cannot reuse the old rules.
    const cacheKey = wikiConfig.apiEndpoint;
    const cached = titleBlacklistCache.get(cacheKey);
    if (cached && now - cached.fetchedAt < TITLEBLACKLIST_TTL_MS) return cached;

    let data;
    try {
        data = await apiGet(wikiConfig.apiEndpoint, {
            action: "query",
            meta: "siteinfo",
            siprop: "titleblacklist|titleblacklistwhitelist"
        }, new CookieJar());
    } catch (err) {
        console.warn(`Could not load titleblacklist for ${wikiConfig.name}:`, err.message);
        return { blacklist: [], whitelist: [] };
    }

    const general = data.query?.general || {};
    const entry = {
        blacklist: parseTitleBlacklistLines(general.titleblacklist),
        whitelist: parseTitleBlacklistLines(general.titleblacklistwhitelist),
        fetchedAt: now
    };
    titleBlacklistCache.set(cacheKey, entry);
    return entry;
}

/**
 * Whether a full page title (e.g. "File:foo.png") is blocked by the wiki's
 * title blacklist, unless it also matches the whitelist.
 */
async function isTitleBlacklisted(wikiKey, title) {
    const { blacklist, whitelist } = await fetchTitleBlacklist(wikiKey);
    if (whitelist.some(regex => regex.test(title))) return false;
    return blacklist.some(regex => regex.test(title));
}

async function performUpload(session, wikiConfig, wikiKey, file, pending) {
    const { FormData: FetchFormData, Blob: FetchBlob } = await getFormDataClasses();
    const form = new FetchFormData();
    form.append("action", "upload");
    form.append("format", "json");
    form.append("filename", file.filename);
    form.append("comment", pending.editComment);
    form.append("text", pending.wikitextByWiki?.[wikiKey] || pending.wikitext);
    form.append("token", session.csrfToken);
    form.append("ignorewarnings", "1");
    form.append("watchlist", "nochange");
    form.append("file", new FetchBlob([file.buffer], { type: file.mime || "application/octet-stream" }), file.filename);

    const res = await fetch(wikiConfig.apiEndpoint, {
        method: "POST",
        headers: apiHeaders(session.jar),
        body: form,
        signal: transferSignal()
    });

    session.jar.update(res);
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    await assertJsonResponse(res);

    const data = await res.json();
    if (data.error) {
        const error = new Error(data.error.info || data.error.code || "Upload failed");
        error.code = data.error.code;
        throw error;
    }
    if (data.upload?.result !== "Success") {
        const warnings = data.upload?.warnings ? Object.keys(data.upload.warnings).join(", ") : "";
        throw new Error(`Upload failed${warnings ? `: ${warnings}` : ""}`);
    }
    const filename = data.upload.filename || file.filename;
    return {
        filename,
        pageUrl: getFilePageUrl(wikiConfig, filename)
    };
}

async function uploadFileToWiki(wikiKey, wikiConfig, file, pending) {
    let session = await getWikiSession(wikiKey, wikiConfig);
    try {
        return await performUpload(session, wikiConfig, wikiKey, file, pending);
    } catch (err) {
        if (err.code !== "badtoken" && !/badtoken|notoken/i.test(String(err.message))) {
            throw err;
        }
        for (const key of [...sessionCache.keys()]) {
            if (key.startsWith(`${wikiKey}@`)) sessionCache.delete(key);
        }
        session = await getWikiSession(wikiKey, wikiConfig, true);
        return performUpload(session, wikiConfig, wikiKey, file, pending);
    }
}

function getFilePageUrl(wikiConfig, filename) {
    const title = `File:${filename}`;
    const encoded = title.split(":").map(part => encodeURIComponent(part.replace(/ /g, "_"))).join(":");
    return `${wikiConfig.articlePath}${encoded}`;
}

async function getWikiFileUrl(wikiKey, filename) {
    const wikiConfig = getServerWiki(UPLOAD?.guildId, wikiKey);
    if (!wikiConfig) throw new UploadError(`Unknown wiki: ${wikiKey}`);
    const session = await getWikiSession(wikiKey, wikiConfig);
    const data = await apiGet(wikiConfig.apiEndpoint, {
        action: "query",
        titles: `File:${filename}`,
        prop: "imageinfo",
        iiprop: "url",
        redirects: 1
    }, session.jar);
    // `query.pages` is an object keyed by page id, not an array.
    const page = Object.values(data.query?.pages || {})[0];
    if (!page || !page.imageinfo || !page.imageinfo[0]?.url) {
        throw new UploadError(`Could not resolve the URL for ${filename} on ${wikiKey}`);
    }
    return page.imageinfo[0].url;
}

// IMAGE MODIFICATIONS (sharp)

async function applyModifications(file, modifications) {
    if (!modifications.length || !isImageFile(file) || isSvgFile(file)) return file;
    if (!sharp) throw new UploadError("Image modifications are unavailable because the sharp package is not installed.");
    let working = file.buffer;
    let pipeline = sharp(working, { animated: false });

    if (modifications.includes("crop")) {
        working = await pipeline.trim().toBuffer();
        pipeline = sharp(working, { animated: false });
    }

    if (modifications.includes("square")) {
        const metadata = await pipeline.metadata();
        const size = Math.max(metadata.width || 0, metadata.height || 0);
        if (size > 0) {
            working = await pipeline.resize(size, size, { fit: "contain", background: { r: 255, g: 255, b: 255, alpha: 0 } }).toBuffer();
            pipeline = sharp(working, { animated: false });
        }
    }

    if (modifications.includes("monochrome")) {
        pipeline = pipeline.grayscale();
    }
    if (modifications.includes("flip-horizontal")) pipeline = pipeline.flop();
    if (modifications.includes("flip-vertical")) pipeline = pipeline.flip();

    const rotation = modifications
        .filter(v => v.startsWith("rotate-"))
        .reduce((sum, v) => sum + Number(v.replace("rotate-", "")), 0);
    if (rotation) pipeline = pipeline.rotate(rotation % 360);

    working = await pipeline.toBuffer();

    return { ...file, buffer: working };
}

function dedupeFilenames(files) {
    const used = new Set();
    return files.map(file => {
        const extension = path.extname(file.filename);
        const base = extension ? file.filename.slice(0, -extension.length) : file.filename;
        let candidate = file.filename;
        let counter = 2;
        while (used.has(candidate.toLowerCase())) {
            candidate = `${base} (${counter})${extension}`;
            counter++;
        }
        used.add(candidate.toLowerCase());
        return { ...file, filename: candidate };
    });
}

// UPLOAD RUNNER

async function processAndUpload(pending) {
    const prepared = [];
    for (const file of pending.files) {
        try {
            prepared.push({ file, output: await applyModifications(file, pending.modifications), error: null });
        } catch (err) {
            prepared.push({ file, output: null, error: err });
        }
    }
    const results = [];
    for (const wikiKey of pending.targetWikiKeys) {
        // Use the wiki config approved with the preview, not the current one.
        const wikiConfig = pending.approvedWikis?.[wikiKey] || getServerWiki(UPLOAD?.guildId, wikiKey);
        if (!wikiConfig) continue;
        for (const item of prepared) {
            if (item.error) {
                results.push({ wikiKey, wikiConfig, file: item.file, ok: false, error: item.error.message || "Image modification failed" });
                continue;
            }
            try {
                const uploaded = await uploadFileToWiki(wikiKey, wikiConfig, item.output, pending);
                results.push({ wikiKey, wikiConfig, file: item.file, ok: true, ...uploaded });
            } catch (err) {
                console.error(`Upload failed on ${wikiConfig.name}:`, err);
                results.push({ wikiKey, wikiConfig, file: item.file, ok: false, error: err.message || "Upload failed" });
            }
            await delay(300);
        }
    }
    return results;
}

/**
 * Builds action rows of link buttons for successful uploads, grouped into one
 * container — no images, like the multi-page results in interactions.js.
 * Max 5 buttons per row, max 25 buttons.
 */
function buildUploadResultButtonRows(results) {
    const rows = [];
    for (let index = 0; index < results.length && index < 25; index += 5) {
        const row = new ActionRowBuilder();
        for (const result of results.slice(index, index + 5)) {
            const wikiConfig = getServerWiki(UPLOAD?.guildId, result.wikiKey);
            const button = new ButtonBuilder()
                .setLabel(String(result.filename).slice(0, 80))
                .setStyle(ButtonStyle.Link)
                .setURL(result.pageUrl);
            if (wikiConfig?.emoji) {
                try { button.setEmoji(wikiConfig.emoji); } catch (err) {}
            }
            row.addComponents(button);
        }
        rows.push(row);
    }
    return rows;
}

async function sendUploadResults(interaction, pending, results) {
    // Successful uploads, deduped by filename.
    const okResults = results.filter(result => result.ok && result.filename && result.pageUrl);

    // Unique successful uploads (by filename).
    const uniqueOk = [];
    const seenFilenames = new Set();
    for (const result of okResults) {
        if (seenFilenames.has(result.filename)) continue;
        seenFilenames.add(result.filename);
        uniqueOk.push(result);
    }

    const wikiNames = pending.targetWikiKeys.map(k => getServerWiki(UPLOAD?.guildId, k)?.name || k).join(", ");
    const header = new TextDisplayBuilder().setContent(`@${pending.username} uploaded ${uniqueOk.length} file${uniqueOk.length === 1 ? "" : "s"} to the ${wikiNames}!`);

    let message = null;
    if (pending.loadingMessage) {
        if (uniqueOk.length > 1) {
            // Group multiple successful uploads into one container: header +
            // link buttons only, no images.
            const container = new ContainerBuilder();
            container.addTextDisplayComponents(header);

            const failed = results.filter(result => !result.ok);
            if (failed.length > 0) {
                const names = failed.map(result => `\`${result.file.filename}\``).join(", ");
                container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# Failed to upload: ${names}`));
            }

            for (const row of buildUploadResultButtonRows(uniqueOk)) {
                container.addActionRowComponents(row);
            }

            message = await pending.loadingMessage.edit({
                content: "",
                components: [container],
                flags: MessageFlags.IsComponentsV2,
                allowedMentions: { parse: [], repliedUser: false }
            }).catch(() => null);
        } else if (uniqueOk.length === 1) {
            const result = uniqueOk[0];
            const wikiConfig = getServerWiki(UPLOAD?.guildId, result.wikiKey);
            if (wikiConfig) {
                try {
                    // Resolve the direct file URL for the media gallery preview.
                    const url = await getWikiFileUrl(result.wikiKey, result.filename);
                    const mime = (result.file && result.file.mime) || "";
                    const title = `File:${result.filename}`;
                    message = await pending.loadingMessage.edit({
                        content: "",
                        components: [header, buildFileContainer(url, mime, title, wikiConfig)],
                        flags: MessageFlags.IsComponentsV2,
                        allowedMentions: { parse: [], repliedUser: false }
                    }).catch(() => null);
                } catch (err) {
                    console.warn(`Could not resolve file URL for ${result.filename}:`, err.message);
                }
            }
        }

        // If the loading message could not be edited (or nothing built),
        // fall back to the ephemeral reply with the results summary.
        if (!message) {
            const lines = ["## Upload results"];
            if (pending.modifications.length > 0) {
                lines.push(`-# Applied: ${pending.modifications.map(v => MODIFICATION_LABELS.get(v) || v).join(", ")}`);
            }
            for (const wikiKey of pending.targetWikiKeys) {
                const wikiConfig = getServerWiki(UPLOAD?.guildId, wikiKey);
                if (!wikiConfig) continue;
                const wikiResults = results.filter(result => result.wikiKey === wikiKey);
                const successCount = wikiResults.filter(result => result.ok).length;
                lines.push("", `**${wikiConfig.name}** — ${successCount}/${wikiResults.length} uploaded`);
                for (const result of wikiResults) {
                    if (result.ok) {
                        lines.push(`- ✅ [${result.filename}](${result.pageUrl})`);
                    } else {
                        lines.push(`- ❌ \`${result.file.filename}\` — ${result.error}`);
                    }
                }
            }
            const chunks = chunkLines(lines, 1900);
            await interaction.editReply(buildNoticePayload(chunks[0])).catch(() => {});
            for (const chunk of chunks.slice(1)) {
                await interaction.followUp({
                    content: chunk,
                    flags: MessageFlags.Ephemeral,
                    allowedMentions: { parse: [], repliedUser: false }
                }).catch(() => {});
            }
        }
    }
}

function buildNoticePayload(text) {
    const container = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
    return {
        components: [container],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [], repliedUser: false }
    };
}

// PENDING REQUESTS

function storePending(pending) {
    pendingUploads.set(pending.id, pending);
    pending.timer = setTimeout(() => {
        pendingUploads.delete(pending.id);
        pending.loadingMessage?.delete().catch(() => {});
    }, getApprovalTtlMs());
    if (pending.timer.unref) pending.timer.unref();
}

function clearPending(pendingId) {
    const pending = pendingUploads.get(pendingId);
    if (pending?.timer) clearTimeout(pending.timer);
    pendingUploads.delete(pendingId);
}

function canManagePending(interaction, pending) {
    return interaction.user.id === pending.userId;
}

// HELPERS

function getApprovalTtlMs() {
    return getUploadConfig().pendingTtlMs ?? 15 * 60 * 1000;
}

function getMaxFileBytes() {
    return getUploadConfig().maxFileBytes ?? 100 * 1024 * 1024;
}

function getMaxTotalBytes() {
    return getUploadConfig().maxTotalBytes ?? 200 * 1024 * 1024;
}

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return "unknown size";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function truncateText(text, maxLength) {
    const value = String(text || "");
    if (value.length <= maxLength) return value;
    return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

function chunkLines(lines, maxLength) {
    const chunks = [];
    let current = "";
    for (const line of lines) {
        const next = current ? `${current}\n${line}` : line;
        if (next.length > maxLength && current) {
            chunks.push(current);
            current = line;
        } else {
            current = next;
        }
    }
    if (current) chunks.push(current);
    return chunks.length > 0 ? chunks : [""];
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function getFormDataClasses() {
    const nodeFetch = await import("node-fetch");
    return {
        FormData: nodeFetch.FormData,
        Blob: nodeFetch.Blob
    };
}

function transferSignal() {
    return AbortSignal.timeout ? AbortSignal.timeout(5 * 60 * 1000) : undefined;
}

module.exports = {
    uploadCommand,
    handleUploadInteraction
};
