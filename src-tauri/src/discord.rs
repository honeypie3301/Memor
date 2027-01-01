use crate::models::ActivityEvent;
use serde_json::{json, Value};
use std::io::{Read, Seek};
use zip::ZipArchive;

pub fn snowflake(id: &str) -> bool {
    !id.is_empty() && id.len() <= 20 && id.bytes().all(|b| b.is_ascii_digit())
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value[key].as_str()
}

fn read_entry<R: Read + Seek>(archive: &mut ZipArchive<R>, index: usize) -> Result<String, String> {
    let file = archive.by_index(index).map_err(|err| err.to_string())?;
    const MAX_BYTES: u64 = 128 * 1024 * 1024;
    if file.size() > MAX_BYTES {
        return Err("Discord archive entry exceeds 128 MiB.".into());
    }
    let mut content = String::new();
    file.take(MAX_BYTES + 1)
        .read_to_string(&mut content)
        .map_err(|err| err.to_string())?;
    if content.len() as u64 > MAX_BYTES {
        return Err("Discord archive entry exceeds 128 MiB.".into());
    }
    Ok(content)
}

fn read_json<R: Read + Seek>(archive: &mut ZipArchive<R>, index: usize) -> Result<Value, String> {
    serde_json::from_str(&read_entry(archive, index)?).map_err(|err| err.to_string())
}

#[derive(Default)]
pub struct DiscordArchive {
    pub events: Vec<ActivityEvent>,
    pub skipped: i64,
    pub errors: Vec<String>,
    pub files: usize,
}

pub fn parse_archive<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    captured_at: &str,
) -> DiscordArchive {
    let mut out = DiscordArchive::default();
    let files: std::collections::HashMap<_, _> = (0..archive.len())
        .filter_map(|index| {
            let file = archive.by_index(index).ok()?;
            (!file.is_dir()).then(|| (file.name().replace('\\', "/").to_lowercase(), index))
        })
        .collect();
    let Some((account_path, account_index)) = files
        .iter()
        .find(|(name, _)| name.ends_with("account/user.json"))
    else {
        return out;
    };
    let root = account_path
        .strip_suffix("account/user.json")
        .unwrap_or_default();
    let messages_root = format!("{root}messages/");
    let mut message_files: Vec<_> = files
        .iter()
        .filter(|(path, _)| path.starts_with(&messages_root) && path.ends_with("/messages.csv"))
        .collect();
    message_files.sort_by_key(|(name, _)| *name);
    if message_files.is_empty() {
        return out;
    }

    let account = match read_json(archive, *account_index) {
        Ok(account) => account,
        Err(err) => {
            out.errors.push(format!("Discord account: {err}"));
            return out;
        }
    };
    let account_id = text(&account, "id").filter(|id| snowflake(id));
    let username = text(&account, "username");
    let display_name = text(&account, "global_name");
    let index = files
        .get(&format!("{messages_root}index.json"))
        .and_then(|i| read_json(archive, *i).ok())
        .unwrap_or(Value::Null);

    for (name, file_index) in message_files {
        out.files += 1;
        let dir = name.strip_suffix("messages.csv").unwrap_or_default();
        let channel = files
            .get(&format!("{dir}channel.json"))
            .and_then(|i| read_json(archive, *i).ok())
            .unwrap_or(Value::Null);
        let fallback_id = dir
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .map(|id| id.trim_start_matches('c'));
        let Some(channel_id) = text(&channel, "id")
            .or(fallback_id)
            .filter(|id| snowflake(id))
        else {
            out.errors
                .push(format!("{name}: Invalid Discord channel ID."));
            continue;
        };
        let guild_id = text(&channel, "guild_id")
            .or_else(|| text(&channel["guild"], "id"))
            .filter(|id| snowflake(id));
        let channel_label = text(&channel, "name")
            .or_else(|| index[channel_id].as_str())
            .or_else(|| text(&index[channel_id], "name"));
        let guild_label = text(&channel["guild"], "name");
        let content = match read_entry(archive, *file_index) {
            Ok(content) => content,
            Err(err) => {
                out.errors.push(format!("{name}: {err}"));
                continue;
            }
        };
        let mut reader = csv::ReaderBuilder::new()
            .flexible(true)
            .from_reader(content.trim_start_matches('\u{feff}').as_bytes());
        let headers = match reader.headers() {
            Ok(headers) => headers.clone(),
            Err(err) => {
                out.errors.push(format!("{name}: {err}"));
                continue;
            }
        };
        let column = |name: &str| {
            headers
                .iter()
                .position(|h| h.trim().eq_ignore_ascii_case(name))
        };
        let (Some(id_col), Some(text_col)) = (column("ID"), column("Contents")) else {
            out.errors
                .push(format!("{name}: Missing ID or Contents column."));
            continue;
        };
        let timestamp_col = column("Timestamp");
        let attachments_col = column("Attachments");
        for record in reader.records() {
            let Ok(row) = record else {
                out.skipped += 1;
                continue;
            };
            let Some(id) = row.get(id_col).filter(|id| snowflake(id)) else {
                out.skipped += 1;
                continue;
            };
            let key = format!("discord:message:{id}");
            let timestamp = timestamp_col
                .and_then(|col| row.get(col))
                .and_then(parse_timestamp);
            let has_media = attachments_col
                .and_then(|col| row.get(col))
                .is_some_and(|value| !value.trim().is_empty());
            let jump = format!(
                "https://discord.com/channels/{}/{channel_id}/{id}",
                guild_id.unwrap_or("@me")
            );
            out.events.push(ActivityEvent {
                id: key.clone(), platform: "discord".into(), event_type: "comment".into(), source_origin: "archive_import".into(),
                account_username: username.map(str::to_owned), account_display_name: display_name.map(str::to_owned),
                post_id: Some(id.to_owned()), post_url: Some(jump), post_text: row.get(text_col).map(str::to_owned),
                post_author_handle: username.map(str::to_owned), post_author_name: display_name.map(str::to_owned),
                target_username: None, target_display_name: None, target_url: None, activity_at: timestamp,
                captured_at: captured_at.into(), source_browser: Some("discord_archive".into()), dedupe_key: key,
                raw_meta: Some(json!({
                    "discordAction": "message", "accountId": account_id, "channelId": channel_id, "guildId": guild_id,
                    "messageId": id, "channelLabel": channel_label, "guildLabel": guild_label, "hasMedia": has_media,
                }).to_string()),
            });
        }
    }
    out
}

fn parse_timestamp(value: &str) -> Option<String> {
    chrono::DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|v| v.to_rfc3339())
        .or_else(|| {
            let normalized = value
                .trim()
                .trim_end_matches(" UTC")
                .trim_end_matches("+00:00")
                .trim_end();
            ["%Y-%m-%d %H:%M:%S%.f", "%Y-%m-%dT%H:%M:%S%.f"]
                .iter()
                .find_map(|fmt| chrono::NaiveDateTime::parse_from_str(normalized, fmt).ok())
                .map(|v| v.and_utc().to_rfc3339())
        })
}
use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManageTarget {
    pub channel_id: String,
    pub message_id: String,
    pub jump_url: String,
    pub expected_text: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManageRequest {
    pub action: String,
    pub ids: Vec<String>,
    pub find: Option<String>,
    pub replacement: Option<String>,
    pub delay_ms: Option<u64>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditPlan {
    pub original: String,
    pub replacement: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManageResult {
    pub message_id: String,
    pub jump_url: String,
    pub status: String,
    pub reason: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManageJob {
    pub id: String,
    pub action: String,
    pub account_id: String,
    pub targets: Vec<ManageTarget>,
    pub results: Vec<ManageResult>,
    pub edit_plans: std::collections::HashMap<String, EditPlan>,
    pub find: Option<String>,
    pub replacement: String,
    pub delay_ms: u64,
    pub next_index: usize,
    pub state: String,
    pub detail: String,
    #[serde(skip)]
    pub worker: Option<String>,
    #[serde(skip)]
    pub heartbeat: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManageProgress {
    pub id: String,
    pub worker: String,
    pub next_index: usize,
    pub state: String,
    pub detail: String,
    pub outcome: Option<String>,
    pub edit_plan: Option<EditPlan>,
}

pub fn start_management(
    db: &crate::db::Database,
    request: ManageRequest,
) -> Result<ManageJob, String> {
    if !matches!(request.action.as_str(), "edit" | "delete")
        || request.ids.is_empty()
        || request.ids.len() > 200
    {
        return Err("Select up to 200 Discord message records.".into());
    }
    let replacement = request.replacement.unwrap_or_default();
    if request.action == "edit"
        && (request.find.as_deref() == Some("")
            || (request.find.is_none() && replacement.trim().is_empty())
            || replacement.encode_utf16().count() > 2000)
    {
        return Err("Enter valid Discord replacement text.".into());
    }
    let mut account_id = None;
    let mut targets = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for id in request.ids {
        let event = db.discord_management_message(&id)?;
        let meta: Value =
            serde_json::from_str(event.raw_meta.as_deref().unwrap_or_default()).unwrap_or_default();
        if !matches!(text(&meta, "discordAction"), Some("message" | "edit")) {
            return Err("Only captured Discord messages can be edited or deleted remotely.".into());
        }
        let owner = text(&meta, "accountId")
            .filter(|id| snowflake(id))
            .ok_or("The Discord message owner is missing.")?;
        if account_id.as_deref().is_some_and(|id| id != owner) {
            return Err("Select messages from one Discord account.".into());
        }
        let channel_id = text(&meta, "channelId")
            .filter(|id| snowflake(id))
            .ok_or("The Discord channel ID is missing.")?;
        let guild_id = text(&meta, "guildId")
            .filter(|id| snowflake(id))
            .unwrap_or("@me");
        let message_id = event
            .post_id
            .as_deref()
            .filter(|id| snowflake(id))
            .ok_or("The Discord message ID is missing.")?;
        let expected_text = event.post_text.unwrap_or_default();
        if seen.insert(message_id.to_owned()) {
            account_id = Some(owner.to_owned());
            targets.push(ManageTarget {
                channel_id: channel_id.into(),
                message_id: message_id.into(),
                expected_text,
                jump_url: format!(
                    "https://discord.com/channels/{guild_id}/{channel_id}/{message_id}"
                ),
            });
        }
    }
    Ok(ManageJob {
        id: format!("{:032x}", rand::random::<u128>()),
        action: request.action,
        account_id: account_id.ok_or("Select a Discord message.")?,
        results: targets.iter().map(|target| ManageResult {
            message_id: target.message_id.clone(),
            jump_url: target.jump_url.clone(),
            status: "pending".into(),
            reason: String::new(),
        }).collect(),
        targets,
        edit_plans: Default::default(),
        find: request.find,
        replacement,
        delay_ms: request.delay_ms.unwrap_or(500).clamp(500, 30000),
        next_index: 0,
        state: "queued".into(),
        detail: "Waiting for Memor Sight.".into(),
        worker: None,
        heartbeat: 0,
    })
}

impl ManageJob {
    pub fn retry_failed(&self) -> Result<Self, String> {
        if self.action != "edit" || !matches!(self.state.as_str(), "completed" | "paused") {
            return Err("Wait for the Discord edit batch to finish or pause.".into());
        }
        let failed: std::collections::HashSet<&str> = self.results.iter()
            .filter(|result| result.status == "failed")
            .map(|result| result.message_id.as_str()).collect();
        if failed.is_empty() {
            return Err("No failed edits to retry.".into());
        }
        let mut job = self.clone();
        job.targets.retain(|target| failed.contains(target.message_id.as_str()));
        for result in &mut job.results {
            if failed.contains(result.message_id.as_str()) {
                result.status = "pending".into();
                result.reason.clear();
            }
        }
        job.id = format!("{:032x}", rand::random::<u128>());
        job.next_index = 0;
        job.state = "queued".into();
        job.detail = "Waiting for Memor Sight to retry failed edits.".into();
        job.worker = None;
        job.heartbeat = 0;
        Ok(job)
    }

    pub fn pause_interrupted(&mut self, reason: &str) {
        self.state = "paused".into();
        self.detail = reason.into();
        if let Some(target) = self.targets.get(self.next_index) {
            if self.edit_plans.contains_key(&target.message_id) {
                if let Some(result) = self.results.iter_mut().find(|result| result.message_id == target.message_id) {
                    result.status = "failed".into();
                    result.reason = reason.into();
                }
            }
        }
    }

    pub fn claim(&mut self, worker: &str) -> Option<Self> {
        let now = chrono::Utc::now().timestamp();
        if self.state == "queued" {
            self.worker = Some(worker.to_owned());
            self.state = "running".into();
        }
        if self.state != "running" {
            return None;
        }
        if self.worker.as_deref() != Some(worker) {
            if now.saturating_sub(self.heartbeat) > 90 {
                self.pause_interrupted("Browser disconnected before confirming the current action.");
            }
            return None;
        }
        self.heartbeat = now;
        Some(self.clone())
    }

    pub fn update(&mut self, progress: ManageProgress) -> bool {
        if self.id != progress.id
            || self.state != "running"
            || self.worker.as_deref() != Some(&progress.worker)
            || progress.next_index < self.next_index
            || progress.next_index > self.next_index + 1
            || progress.next_index > self.targets.len()
            || !matches!(progress.state.as_str(), "running" | "paused" | "completed")
            || (progress.state == "completed" && progress.next_index != self.targets.len())
        {
            return false;
        }
        if let Some(target) = self.targets.get(self.next_index) {
            if let Some(plan) = progress.edit_plan {
                if self.action != "edit" || progress.next_index != self.next_index {
                    return false;
                }
                self.edit_plans.insert(target.message_id.clone(), plan);
            }
            let outcome = if progress.state == "paused" {
                Some("failed")
            } else if progress.next_index > self.next_index {
                Some(match progress.outcome.as_deref() {
                    Some("confirmed") => "confirmed",
                    Some("unchanged") => "unchanged",
                    Some("failed") => "failed",
                    _ => "processed",
                })
            } else {
                None
            };
            if let Some(status) = outcome {
                if let Some(result) = self.results.iter_mut().find(|result| result.message_id == target.message_id) {
                    result.status = status.into();
                    result.reason = progress.detail.chars().take(500).collect();
                }
                if status != "failed" {
                    self.edit_plans.remove(&target.message_id);
                }
            }
        }
        self.next_index = progress.next_index;
        self.state = progress.state;
        self.detail = progress.detail.chars().take(500).collect();
        self.heartbeat = chrono::Utc::now().timestamp();
        true
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::{write::SimpleFileOptions, ZipWriter};

    #[test]
    fn discord_csv_archive_keeps_full_message_id_and_quoted_text() {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for (path, data) in [
            ("package/account/user.json", r#"{"id":"555","username":"tester"}"#),
            ("package/messages/index.json", r#"{"222":"Channel"}"#),
            ("package/messages/c222/channel.json", r#"{"id":"222","guild":{"id":"333","name":"Server"}}"#),
            ("package/messages/c222/messages.csv", "ID,Timestamp,Contents,Attachments\r\n90071992547409939,2026-12-31 01:00:00 UTC,\"First\r\nSecond\",file.png\r\n"),
        ] {
            zip.start_file(path, SimpleFileOptions::default()).unwrap();
            zip.write_all(data.as_bytes()).unwrap();
        }
        let mut zip = ZipArchive::new(zip.finish().unwrap()).unwrap();
        let result = parse_archive(&mut zip, "2026-12-31T02:00:00Z");
        assert!(result.errors.is_empty());
        let message = &result.events[0];
        assert_eq!(message.id, "discord:message:90071992547409939");
        assert_eq!(message.post_text.as_deref(), Some("First\r\nSecond"));
        assert_eq!(
            message.post_url.as_deref(),
            Some("https://discord.com/channels/333/222/90071992547409939")
        );
    }
}
