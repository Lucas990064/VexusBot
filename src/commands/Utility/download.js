import { SlashCommandBuilder, MessageFlags, AttachmentBuilder } from 'discord.js';
import axios from 'axios';
import { successEmbed, infoEmbed, warningEmbed } from '../../utils/embeds.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { getDownloadKey } from '../../utils/database/keys.js';

// Discord's default upload limit for bots. Bigger files need to be shared as a link.
const MAX_FILE_BYTES = 10 * 1024 * 1024;

const HOW_TO_ADD =
    'Run `/download file:` and attach a file, or `/download link:` and paste a download link.';

// Returns { download } on success or { problem } with a message for the owner.
async function buildDownload(file, link) {
    if (file && link) {
        return { problem: 'Add either a file or a link, not both.' };
    }

    if (link) {
        const url = URL.parse(link.trim());
        if (!url || !['http:', 'https:'].includes(url.protocol)) {
            return { problem: 'The link must start with `http://` or `https://`.' };
        }
        if (['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname)) {
            return { problem: 'Discord file links expire. Upload the file with `/download file:` instead.' };
        }
        return { download: { type: 'link', url: url.href } };
    }

    if (file.size > MAX_FILE_BYTES) {
        return { problem: 'That file is over 10 MB. Host it somewhere and use `/download link:` instead.' };
    }

    // Discord's attachment URLs expire, so keep a copy of the file itself.
    const response = await axios.get(file.url, {
        responseType: 'arraybuffer',
        timeout: 30000,
        maxContentLength: MAX_FILE_BYTES,
    });

    return {
        download: {
            type: 'file',
            name: file.name,
            data: Buffer.from(response.data).toString('base64'),
        },
    };
}

export default {
    data: new SlashCommandBuilder()
        .setName('download')
        .setDescription("Get this server's download")
        .setDMPermission(false)
        .addAttachmentOption((option) =>
            option.setName('file').setDescription('Server owner only: set the file people download'))
        .addStringOption((option) =>
            option.setName('link').setDescription('Server owner only: set a download link instead'))
        .addBooleanOption((option) =>
            option.setName('remove').setDescription('Server owner only: remove the current download')),

    async execute(interaction, guildConfig, client) {
        const deferred = await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
        if (!deferred) return;

        const reply = (payload) => InteractionHelper.safeEditReply(interaction, payload);
        const { guild } = interaction;

        if (!guild) {
            return reply({ embeds: [warningEmbed('Server only', 'Use this command inside a server.')] });
        }

        // Prefix commands can only fetch the download; setting it is slash-only.
        const isSlash = !interaction._isPrefixCommand;
        const file = isSlash ? interaction.options.getAttachment('file') : null;
        const link = isSlash ? interaction.options.getString('link') : null;
        const remove = isSlash ? interaction.options.getBoolean('remove') : false;
        const isOwner = interaction.user.id === guild.ownerId;
        const key = getDownloadKey(guild.id);

        if (file || link || remove) {
            if (!isOwner) {
                return reply({ embeds: [warningEmbed('Not allowed', 'Only the server owner can change the download.')] });
            }

            if (remove) {
                if (file || link) {
                    return reply({ embeds: [warningEmbed('Pick one', 'Use `remove` on its own.')] });
                }
                await client.db.delete(key);
                return reply({ embeds: [successEmbed('Download removed', HOW_TO_ADD)] });
            }

            let result;
            try {
                result = await buildDownload(file, link);
            } catch (error) {
                logger.error('Failed to fetch the uploaded download file:', error);
                result = { problem: 'I could not read that file. Please try uploading it again.' };
            }

            if (result.problem) {
                return reply({ embeds: [warningEmbed('Download not saved', result.problem)] });
            }

            if (await client.db.set(key, result.download) === false) {
                return reply({ embeds: [warningEmbed('Download not saved', 'The database is unavailable. Try again shortly.')] });
            }

            return reply({ embeds: [successEmbed('Download saved', 'Anyone here can now get it with `/download`.')] });
        }

        const download = await client.db.get(key);

        if (!download) {
            const message = isOwner
                ? `There is no download yet. Please add one.\n${HOW_TO_ADD}`
                : `There is no download yet. <@${guild.ownerId}>, the server owner, needs to add one.\n${HOW_TO_ADD}`;
            return reply({ embeds: [infoEmbed('No download yet', message)] });
        }

        if (download.type === 'link') {
            return reply({ content: `Here is your download: ${download.url}` });
        }

        const attachment = new AttachmentBuilder(Buffer.from(download.data, 'base64'), { name: download.name });
        return reply({ content: 'Here is your download:', files: [attachment] });
    },
};
