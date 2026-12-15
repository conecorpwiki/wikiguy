const { fetch, assertJsonResponse } = require("./utils.js");
const { getBotUserAgent } = require("../bot/name.js");
const {
    ContainerBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    MessageFlags,
    TextDisplayBuilder
} = require("discord.js");

// File replies must never ping or notify anyone, including the user who
// triggered them. `parse: []` disables user/role/everyone mentions in the
// reply content (including component text such as the file button label),
// while `repliedUser: false` disables the implicit reply ping.
const NO_MENTIONS = { parse: [], repliedUser: false };

/**
 * Builds a container that shows a file (a media gallery item for
 * images/videos, a file component for other files) plus an action-row
 * button linking to the file page.
 * @param {string} url - The direct file URL.
 * @param {string} mime - The MIME type of the file.
 * @param {string} title - The MediaWiki page title (e.g. "File:foo.png").
 * @param {object} wikiConfig - The wiki configuration.
 * @returns {ContainerBuilder}
 */
function buildFileContainer(url, mime, title, wikiConfig) {
    const container = new ContainerBuilder();

    const isPictureOrVideo = mime.startsWith("image/") || mime.startsWith("video/");

    if (isPictureOrVideo) {
        const mediaGallery = new MediaGalleryBuilder();
        mediaGallery.addItems(new MediaGalleryItemBuilder().setURL(url));
        container.addMediaGalleryComponents(mediaGallery);
    } else {
        // FileBuilder only accepts attachment:// references, so link instead.
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(`[Download ${title}](<${url}>)`)
        );
    }

    // Action Row with Button
    const parts = title.split(':').map(s => encodeURIComponent(s.replace(/ /g, "_")));
    const pageUrl = `${wikiConfig.articlePath}${parts.join(':')}`;

    const row = new ActionRowBuilder();
    const btn = new ButtonBuilder()
        .setLabel(title.slice(0, 80))
        .setStyle(ButtonStyle.Link)
        .setURL(pageUrl);

    if (wikiConfig.emoji) {
        try {
            btn.setEmoji(wikiConfig.emoji);
        } catch (err) {
            console.warn("Failed to set emoji on button:", err.message);
        }
    }
    row.addComponents(btn);
    container.addActionRowComponents(row);

    return container;
}

/**
 * Handles the /wiki file command.
 * @param {object} wikiConfig - The wiki configuration object.
 * @param {string} fileName - The name of the file to fetch.
 * @param {object} interaction - The Discord interaction object.
 */
async function handleFileRequest(wikiConfig, fileName, interaction) {
    // Ensure fileName starts with "File:" (namespace 6)
    let searchTitle = fileName;
    if (!searchTitle.toLowerCase().startsWith("file:")) {
        searchTitle = "File:" + fileName;
    }

    const params = new URLSearchParams({
        action: "query",
        titles: searchTitle,
        prop: "imageinfo",
        iiprop: "url|mime",
        format: "json",
        redirects: 1
    });

    try {
        const res = await fetch(`${wikiConfig.apiEndpoint}?${params.toString()}`, {
            headers: { "User-Agent": getBotUserAgent() }
        });

        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
        await assertJsonResponse(res);

        const json = await res.json();
        const pages = json.query?.pages;
        if (!pages) {
            if (interaction.deferred || interaction.replied) {
                return interaction.followUp({ content: "File not found.", ephemeral: true, allowedMentions: NO_MENTIONS });
            }
            return interaction.reply({ content: "File not found.", ephemeral: true, allowedMentions: NO_MENTIONS });
        }

        const page = Object.values(pages)[0];
        if (page.missing !== undefined) {
            if (interaction.deferred || interaction.replied) {
                return interaction.followUp({ content: `File "${fileName}" not found on [${wikiConfig.name}](<${wikiConfig.baseUrl}>).`, ephemeral: true, allowedMentions: NO_MENTIONS });
            }
            return interaction.reply({ content: `File "${fileName}" not found on [${wikiConfig.name}](<${wikiConfig.baseUrl}>).`, ephemeral: true, allowedMentions: NO_MENTIONS });
        }

        const info = page.imageinfo?.[0];
        if (!info) {
            if (interaction.deferred || interaction.replied) {
                return interaction.followUp({ content: "Could not retrieve file information.", ephemeral: true, allowedMentions: NO_MENTIONS });
            }
            return interaction.reply({ content: "Could not retrieve file information.", ephemeral: true, allowedMentions: NO_MENTIONS });
        }

        const url = info.url;
        const mime = info.mime || "";
        const title = page.title;

        const container = new ContainerBuilder();

        const isPictureOrVideo = mime.startsWith("image/") || mime.startsWith("video/");

        if (isPictureOrVideo) {
            const mediaGallery = new MediaGalleryBuilder();
            mediaGallery.addItems(new MediaGalleryItemBuilder().setURL(url));
            container.addMediaGalleryComponents(mediaGallery);
        } else {
            // Audio or non-media
            const fileComp = new FileBuilder().setURL(url);
            container.addFileComponents(fileComp);
        }

        // Action Row with Button
        const parts = title.split(':').map(s => encodeURIComponent(s.replace(/ /g, "_")));
        const pageUrl = `${wikiConfig.articlePath}${parts.join(':')}`;

        const row = new ActionRowBuilder();
        const btn = new ButtonBuilder()
            .setLabel(title.slice(0, 80))
            .setStyle(ButtonStyle.Link)
            .setURL(pageUrl);

        if (wikiConfig.emoji) {
            try {
                btn.setEmoji(wikiConfig.emoji);
            } catch (err) {
                console.warn("Failed to set emoji on button:", err.message);
            }
        }
        row.addComponents(btn);
        container.addActionRowComponents(row);

        const reply = interaction.deferred || interaction.replied ? interaction.editReply : interaction.reply;
        return await reply.call(interaction, {
            content: "",
            components: [container],
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: NO_MENTIONS
        });

    } catch (err) {
        console.error("Error in handleFileRequest:", err);
        try {
            if (interaction.deferred || interaction.replied) {
                return await interaction.followUp({ content: "An error occurred while fetching the file information.", ephemeral: true, allowedMentions: NO_MENTIONS });
            }
            return await interaction.reply({ content: "An error occurred while fetching the file information.", ephemeral: true, allowedMentions: NO_MENTIONS });
        } catch (secondaryErr) {
            console.error("Failed to send error reply:", secondaryErr);
        }
    }
}

module.exports = { handleFileRequest, buildFileContainer };

