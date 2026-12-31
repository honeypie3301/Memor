export const isSnowflake = (value) => typeof value === 'string' && /^\d{1,20}$/.test(value);

const eventTypes = {
  message: 'comment', edit: 'comment', delete: 'comment',
  friend: 'follow', unfriend: 'unfollow',
  reaction: 'like', unreaction: 'unlike',
};

function timestamp(value, fallback) {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback;
}

export function makeDiscordEvent(details, browser, now = new Date().toISOString()) {
  const { kind, me, message, user, channelId, guildId, channelLabel, guildLabel, emoji } = details;
  if (!Object.hasOwn(eventTypes, kind) || !isSnowflake(me?.id)) return null;
  const userId = details.userId || user?.id;
  const relationship = kind === 'friend' || kind === 'unfriend';
  const messageId = message?.id || details.messageId;
  if (relationship ? !isSnowflake(userId) : !isSnowflake(messageId) || !isSnowflake(channelId)) return null;
  if (!relationship && guildId && !isSnowflake(guildId)) return null;
  if (message && message.author?.id !== me.id) return null;
  const originalTime = timestamp(message?.timestamp, null);
  const actionTime = kind === 'message' ? originalTime :
    kind === 'edit' ? timestamp(message?.edited_timestamp, now) : now;
  const dedupeKey = kind === 'message' ? 'discord:message:' + messageId :
    kind === 'edit' ? 'discord:edit:' + messageId + ':' + actionTime :
    kind === 'delete' ? 'discord:delete:' + messageId :
    relationship && details.snapshot ? 'discord:friend:' + me.id + ':' + userId + ':' + now :
    'discord:' + kind + ':' + me.id + ':' + (userId || messageId) + ':' + (emoji || '') + ':' + now;
  const media = message?.attachments?.length > 0 || message?.embeds?.length > 0;
  return {
    id: dedupeKey, dedupeKey, platform: 'discord', eventType: eventTypes[kind],
    sourceOrigin: 'live_extension', accountUsername: me.username || null,
    accountDisplayName: me.global_name || null,
    postId: relationship ? null : messageId,
    postUrl: relationship ? null : 'https://discord.com/channels/' + (guildId || '@me') + '/' + channelId + '/' + messageId,
    postText: typeof (message?.content ?? details.content) === 'string' ? (message?.content ?? details.content) : null,
    postAuthorHandle: message?.author?.username || null,
    postAuthorName: message?.author?.global_name || details.authorLabel || null,
    targetUsername: relationship ? user?.username || null : null,
    targetDisplayName: relationship ? user?.global_name || user?.display_name || user?.username || null : null,
    targetUrl: relationship ? 'https://discord.com/users/' + userId : null,
    activityAt: details.snapshot ? null : actionTime, capturedAt: now, sourceBrowser: browser,
    rawMeta: JSON.stringify({ discordAction: kind, accountId: me.id, guildId, channelId, messageId,
      channelLabel, guildLabel, userId, emoji, hasMedia: Boolean(media), snapshot: Boolean(details.snapshot) }),
  };
}
