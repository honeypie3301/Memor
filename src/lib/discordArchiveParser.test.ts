import test from 'node:test';
import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';
import { parseDiscordArchiveZipBytes } from './discordArchiveParser';
import { deduplicateActivities } from './activityStore';

test('Discord data package preserves snowflakes, quoted content, metadata, and canonical dedupe', () => {
  const zip = zipSync({
    'package/account/user.json': strToU8('{"id":"90071992547409934","username":"test"}'),
    'package/messages/index.json': strToU8('{"222":"Archive label"}'),
    'package/messages/c222/channel.json': strToU8('{"id":"222","guild":{"id":"333","name":"Server"}}'),
    'package/messages/c222/messages.csv': strToU8('ID,Timestamp,Contents,Attachments\r\n90071992547409939,2026-12-31 01:00:00 UTC,"First line\r\nsecond ""quoted"" line",file.png\r\n'),
  });
  const result = parseDiscordArchiveZipBytes(zip);
  assert.equal(result.errorCount, 0);
  const [event] = result.events;
  assert.equal(event.postId, '90071992547409939');
  assert.equal(event.activityAt, '2026-12-31T01:00:00.000Z');
  assert.equal(event.postText, 'First line\r\nsecond "quoted" line');
  assert.equal(event.postUrl, 'https://discord.com/channels/333/222/90071992547409939');
  assert.equal(JSON.parse(event.rawMeta || '{}').channelLabel, 'Archive label');
  assert.equal(deduplicateActivities([{ ...event, sourceOrigin: 'live_extension' }], result.events).duplicateCount, 1);
});
