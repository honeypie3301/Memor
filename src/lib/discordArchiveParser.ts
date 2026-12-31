import { strFromU8, unzipSync } from 'fflate';
import type { ActivityEvent } from '../types/activity';
import type { ParsedArchiveResult } from './archiveParser';

const isId = (value: unknown): value is string => typeof value === 'string' && /^\d{1,20}$/.test(value);
const asText = (value: unknown) => typeof value === 'string' ? value : null;

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = text.charCodeAt(0) === 0xfeff ? 1 : 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"' && quoted && text[index + 1] === '"') {
      cell += '"';
      index++;
    } else if (char === '"' && (quoted || cell === '')) {
      quoted = !quoted;
    } else if (!quoted && (char === ',' || char === '\n' || char === '\r')) {
      row.push(cell);
      cell = '';
      if (char !== ',') {
        rows.push(row);
        row = [];
        if (char === '\r' && text[index + 1] === '\n') index++;
      }
    } else {
      cell += char;
    }
  }
  if (quoted) throw new Error('Unclosed quoted CSV field.');
  if (row.length || cell.length) rows.push([...row, cell]);
  return rows;
}

function parseTimestamp(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  const iso = value.trim().replace(' ', 'T').replace(/ UTC$/, 'Z');
  const date = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : iso + 'Z');
  return Number.isFinite(date) ? new Date(date).toISOString() : null;
}

export function parseDiscordArchiveZipBytes(zipBytes: Uint8Array, capturedAt = new Date().toISOString()): ParsedArchiveResult {
  const files = unzipSync(zipBytes, {
    filter: ({ name, originalSize }) => originalSize <= 128 * 1024 * 1024 &&
      /(?:^|\/)(?:account\/user\.json|messages\/(?:index\.json|[^/]+\/(?:messages\.csv|channel\.json)))$/i.test(name),
  });
  const paths = new Map(Object.keys(files).map((name) => [name.toLowerCase(), name]));
  const result: ParsedArchiveResult = { events: [], skippedCount: 0, errorCount: 0, errors: [], detectedFiles: [] };
  const accountPath = [...paths.keys()].find((name) => name.endsWith('account/user.json'));
  if (!accountPath) return result;
  const messagesRoot = accountPath.slice(0, -'account/user.json'.length) + 'messages/';
  const messageFiles = [...paths.keys()].filter((name) => name.startsWith(messagesRoot) && name.endsWith('/messages.csv')).sort();
  if (messageFiles.length === 0) return result;

  const read = (name: string) => {
    const path = paths.get(name);
    return path ? strFromU8(files[path]) : '';
  };
  const readJson = (name: string) => {
    const text = read(name);
    return text ? JSON.parse(text) : {};
  };
  function report(name: string, err: unknown) {
    result.errorCount++;
    result.errors.push(name + ' — ' + (err instanceof Error ? err.message : 'Invalid Discord archive entry.'));
  }
  let account;
  let index;
  try {
    account = readJson(accountPath);
  } catch (err) {
    report(accountPath, err);
    return result;
  }
  try {
    index = readJson(messagesRoot + 'index.json');
  } catch (err) {
    report(messagesRoot + 'index.json', err);
  }
  const accountId = isId(account?.id) ? account.id : null;
  const username = asText(account?.username);
  const displayName = asText(account?.global_name);
  for (const name of messageFiles) {
    result.detectedFiles.push(paths.get(name) || name);
    try {
      const dir = name.slice(0, -'messages.csv'.length);
      const channel = readJson(dir + 'channel.json');
      const channelId = channel?.id ?? dir.split('/').at(-2)?.replace(/^c/, '');
      if (!isId(channelId)) throw new Error('Invalid Discord channel ID.');
      const guildId = channel?.guild_id ?? channel?.guild?.id;
      const guild = isId(guildId) ? guildId : null;
      const indexEntry = index?.[channelId];
      const channelLabel = asText(channel?.name) ?? asText(indexEntry) ?? asText(indexEntry?.name);
      const [header = [], ...rows] = parseCsv(read(name));
      const column = (key: string) => header.findIndex((value) => value.trim().toLowerCase() === key);
      const idIndex = column('id');
      const contentIndex = column('contents');
      const timestampIndex = column('timestamp');
      const attachmentIndex = column('attachments');
      if (idIndex === -1 || contentIndex === -1) throw new Error('Missing ID or Contents column.');
      for (const row of rows) {
        const messageId = row[idIndex];
        if (!isId(messageId)) {
          result.skippedCount++;
          continue;
        }
        const id = 'discord:message:' + messageId;
        const event: ActivityEvent = {
          id, dedupeKey: id, platform: 'discord', eventType: 'comment', sourceOrigin: 'archive_import',
          accountUsername: username, accountDisplayName: displayName, postId: messageId,
          postUrl: 'https://discord.com/channels/' + (guild || '@me') + '/' + channelId + '/' + messageId,
          postText: row[contentIndex] ?? null, postAuthorHandle: username, postAuthorName: displayName,
          targetUsername: null, targetDisplayName: null, targetUrl: null,
          activityAt: parseTimestamp(row[timestampIndex]), capturedAt, sourceBrowser: 'discord_archive',
          rawMeta: JSON.stringify({ discordAction: 'message', accountId, channelId, guildId: guild, messageId,
            channelLabel, guildLabel: asText(channel?.guild?.name), hasMedia: Boolean(row[attachmentIndex]?.trim()) }),
        };
        result.events.push(event);
      }
    } catch (err) {
      report(name, err);
    }
  }
  return result;
}
