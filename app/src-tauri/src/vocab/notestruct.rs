//! 115 笔记录入保留结构：把笔记里认出的知识点（note_item）和词与词的关系（word_group）存进库。
//!
//! - 词本身照旧进 review_word（词库页、详情页、到期逻辑都靠它）：已有同词不新建，只补 note_item。
//! - 同一批可以分几次写（先写有把握的，用户之后确认拿不准的）；撤回按 batch_id 整批软删除。
//! - 原图（每页一张 JPEG）存在应用数据目录的 `note-pages/`，不同步。

use chrono::{NaiveDate, SecondsFormat, Utc};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use super::schema;

/// 124：用户确认过的改动（和 AI 核对笔记）与撤销。
pub mod change;

/// 带这些标签的词进复习（🌱待考察），其它进冷库。标签文字不含开头的 #。
pub const REVIEW_TAGS: [&str; 3] = ["好东西", "同义替换", "期末语料收集"];
/// 119：fix = 作文复盘页上自己的改错（word 原来写的 / gloss_en 改成的 / gloss_zh 原因），
/// rule = 自己定的规矩（word 原话），sentence = C 部分练习里存下的句子（不进复习）。
const KINDS: [&str; 6] = ["word", "table", "fix", "rule", "sentence", "habit"];
/// 119：说明书段落。'' = 还没归类过。和前端 utils/vocab/partc.ts 保持一致。
const SECTIONS: [&str; 8] = ["总体介绍", "尺寸外观", "材料设计", "功能技术", "优势结论", "衔接", "未归类", ""];
const GROUP_KINDS: [&str; 4] = ["近义", "易混", "同形", "词族"];
const REGISTERS: [&str; 4] = ["正式", "中性", "口语", ""];
/// 123：近义组成员的分工。'' = 没标（旧数据也读成这个）。
const ROLES: [&str; 3] = ["升级词", "原说法", ""];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GroupMember {
  pub word: String,
  #[serde(default)]
  pub word_key: String,
  #[serde(default)]
  pub register: String,
  #[serde(default)]
  pub role: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteItemIn {
  #[serde(default = "default_kind")]
  pub kind: String,
  pub word: String,
  #[serde(default)]
  pub pos: String,
  #[serde(default)]
  pub gloss_zh: String,
  #[serde(default)]
  pub gloss_en: String,
  /// JSON 数组文本，如 `[{"gloss_zh":"委员会"}]`；没有就 `[]`
  #[serde(default)]
  pub senses: String,
  #[serde(default)]
  pub register: String,
  #[serde(default)]
  pub example: String,
  #[serde(default)]
  pub tags: Vec<String>,
  #[serde(default)]
  pub headword_only: bool,
  #[serde(default)]
  pub source_label: String,
  #[serde(default)]
  pub source_page: String,
  #[serde(default)]
  pub bbox: String,
  /// 119：说明书段落（只有练习存句时直接带上；其它留空，等归类）
  #[serde(default)]
  pub section: String,
}

fn default_kind() -> String { "word".into() }

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteGroupIn {
  pub kind: String,
  pub members: Vec<GroupMember>,
  #[serde(default)]
  pub diff_note: String,
  #[serde(default)]
  pub source_label: String,
}

/// 某一批合并进已有关系组时带来的东西（存在 word_group.merge_log 里），撤回那一批时靠它还原。
#[derive(Debug, Clone, Serialize, Deserialize)]
struct MergeRecord {
  batch_id: String,
  label: String,
  diff_note: String,
  /// 组的来源里这一段是因为这条记录才出现的
  added_label: bool,
  /// 组的区别说明是这条记录填上的
  added_diff: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteIngestRequest {
  pub batch_id: String,
  /// 本机日期 YYYY-MM-DD（写进复习词的「加入日期」）
  pub date: String,
  #[serde(default)]
  pub items: Vec<NoteItemIn>,
  #[serde(default)]
  pub groups: Vec<NoteGroupIn>,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NoteIngestResult {
  pub batch_id: String,
  /// 新写入的词条（kind = word）
  pub words_added: i64,
  /// 其中进复习（🌱待考察）的新复习词数
  pub review_added: i64,
  /// 其中进冷库的新复习词数
  pub cold_added: i64,
  /// 词库里本来就有、只补了 note_item 的词数
  pub words_existing: i64,
  pub tables_added: i64,
  /// 119：新写入的改错、规矩、练习句
  pub fixes_added: i64,
  pub rules_added: i64,
  pub sentences_added: i64,
  pub groups_added: i64,
  pub groups_merged: i64,
  /// 已经录过（同词同类型）而跳过的条数
  pub skipped: i64,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NoteUndoResult {
  pub items: i64,
  pub words: i64,
  pub groups: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NoteItemOut {
  pub id: String,
  pub kind: String,
  pub word_key: String,
  pub word: String,
  pub pos: String,
  pub gloss_zh: String,
  pub gloss_en: String,
  pub senses: String,
  pub register: String,
  pub usage_tip: String,
  pub example: String,
  pub tags: String,
  pub headword_only: bool,
  pub source_label: String,
  pub source_page: String,
  pub bbox: String,
  pub batch_id: String,
  pub word_id: String,
  /// 116：AI 顺带给的补充常见近义词（JSON 字符串数组），不进复习、不进库。
  pub extra_synonyms: String,
  /// 119：说明书段落，'' = 还没归类过。
  pub section: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WordGroupOut {
  pub id: String,
  pub kind: String,
  pub members: String,
  pub diff_note: String,
  pub source_label: String,
  pub batch_id: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NoteListResult {
  pub items: Vec<NoteItemOut>,
  pub groups: Vec<WordGroupOut>,
}

pub fn normalize_word(word: &str) -> String {
  word.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

fn clean_tag(tag: &str) -> String {
  tag.trim().trim_start_matches(['#', '＃']).trim().to_string()
}

/// 含任一「进复习」标签 → 🌱待考察，否则 🧊冷库。
pub fn status_for_tags(tags: &[String]) -> &'static str {
  if tags.iter().any(|tag| REVIEW_TAGS.contains(&clean_tag(tag).as_str())) { "🌱待考察" } else { "🧊冷库" }
}

fn valid_json_array(text: &str) -> bool {
  matches!(serde_json::from_str::<serde_json::Value>(text), Ok(serde_json::Value::Array(_)))
}

/// 复习词来源：「笔记 12.3 第 2 页」（去掉 .pdf / .jpg 之类扩展名）。
fn review_source(label: &str) -> String {
  let mut text = label.trim().to_string();
  for ext in [".pdf", ".jpeg", ".jpg", ".png", ".webp"] {
    if let Some(index) = text.to_lowercase().find(ext) {
      text.replace_range(index..index + ext.len(), "");
      break;
    }
  }
  if text.is_empty() { "笔记".into() } else { format!("笔记 {text}") }
}

fn one_line(text: &str) -> String {
  text.replace(['\r', '\n', '|'], " ").trim().to_string()
}

pub fn ingest_at(path: &Path, request: NoteIngestRequest) -> Result<NoteIngestResult, String> {
  if let Some(parent) = path.parent() {
    fs::create_dir_all(parent).map_err(|error| format!("创建词库数据目录失败：{error}"))?;
  }
  let conn = schema::open(path).map_err(|error| format!("打开词库数据库失败：{error}"))?;
  let now = Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true);
  ingest(&conn, request, &now)
}

pub fn ingest(conn: &Connection, request: NoteIngestRequest, now: &str) -> Result<NoteIngestResult, String> {
  let tx = conn.unchecked_transaction().map_err(|error| format!("开启事务失败：{error}"))?;
  let out = ingest_in(&tx, request, now)?;
  tx.commit().map_err(|error| format!("提交失败：{error}"))?;
  Ok(out)
}

/// 写库本体：不开事务，由调用方包在事务里（124 的改动要和快照放在同一个事务）。
fn ingest_in(tx: &Connection, request: NoteIngestRequest, now: &str) -> Result<NoteIngestResult, String> {
  if request.batch_id.trim().is_empty() { return Err("缺少批次编号".into()); }
  if NaiveDate::parse_from_str(&request.date, "%Y-%m-%d").is_err() {
    return Err("日期必须是有效的 YYYY-MM-DD".into());
  }
  if request.items.len() > 2000 || request.groups.len() > 1000 { return Err("一次写入的内容太多".into()); }
  let mut out = NoteIngestResult { batch_id: request.batch_id.clone(), ..Default::default() };
  let mut ord: i64 = tx.query_row("SELECT COALESCE(MAX(ord), 0) + 1 FROM review_word", [], |row| row.get(0))
    .map_err(|error| format!("读取复习库顺序失败：{error}"))?;

  for item in &request.items {
    let word = item.word.trim();
    if !KINDS.contains(&item.kind.as_str()) { return Err(format!("不支持的条目类型：{}", item.kind)); }
    // 规矩、改错、练习句是整句话，放宽到 600 字；习惯是一句规则，最多 300 字。
    let limit = if matches!(item.kind.as_str(), "fix" | "rule" | "sentence") { 600 } else if item.kind == "habit" { 300 } else { 200 };
    if word.is_empty() || word.chars().count() > limit { return Err(format!("词目不能为空，且不能超过 {limit} 个字符")); }
    if item.kind == "fix" && item.gloss_en.trim().is_empty() { return Err(format!("改错「{word}」缺少改法")); }
    if !SECTIONS.contains(&item.section.as_str()) { return Err(format!("不支持的段落：{}", item.section)); }
    if !REGISTERS.contains(&item.register.as_str()) { return Err(format!("不支持的语体：{}", item.register)); }
    let senses = if item.senses.trim().is_empty() { "[]".to_string() } else { item.senses.trim().to_string() };
    if !valid_json_array(&senses) { return Err(format!("「{word}」的多义项不是 JSON 数组")); }
    let tags: Vec<String> = item.tags.iter().map(|tag| clean_tag(tag)).filter(|tag| !tag.is_empty()).collect();
    let tags_json = serde_json::to_string(&tags).map_err(|error| error.to_string())?;
    let key = normalize_word(word);

    // 已录过（同类型同词）：词条只有词头、这次有内容时补上；否则跳过。
    // 改错要「原来写的」和「改成的」都一样才算同一条（同一个错法可能有两种改法）。
    let existing: Option<(String, i64)> = {
      let mut stmt = tx.prepare(
        "SELECT id, headword_only, gloss_en FROM note_item WHERE kind = ?1 AND word_key = ?2 AND deleted = 0 ORDER BY created_at",
      ).map_err(|error| error.to_string())?;
      let rows = stmt.query_map(params![item.kind, key], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, String>(2)?)))
        .map_err(|error| error.to_string())?.collect::<rusqlite::Result<Vec<_>>>().map_err(|error| error.to_string())?;
      rows.into_iter()
        .find(|(_, _, revised)| item.kind != "fix" || normalize_word(revised) == normalize_word(&item.gloss_en))
        .map(|(id, head, _)| (id, head))
    };
    if let Some((id, was_headword)) = existing {
      if item.kind == "fix" && !item.gloss_zh.trim().is_empty() {
        tx.execute("UPDATE note_item SET gloss_zh = ?2, updated_at = ?3 WHERE id = ?1 AND gloss_zh = ''",
          params![id, item.gloss_zh.trim(), now]).map_err(|error| format!("补全改错原因失败：{error}"))?;
      }
      if was_headword == 1 && !item.headword_only {
        tx.execute(
          "UPDATE note_item SET pos = ?2, gloss_zh = ?3, gloss_en = ?4, senses = ?5, register = ?6, example = ?7, tags = ?8,
             headword_only = 0, updated_at = ?9 WHERE id = ?1",
          params![id, item.pos, item.gloss_zh, item.gloss_en, senses, item.register, item.example, tags_json, now],
        ).map_err(|error| format!("补全笔记条目失败：{error}"))?;
      }
      out.skipped += 1;
      continue;
    }

    let mut word_id = String::new();
    if item.kind == "word" {
      let found: Option<String> = tx.query_row(
        "SELECT id FROM review_word WHERE word_norm = ?1 AND deleted = 0 LIMIT 1", [&key], |row| row.get(0),
      ).ok();
      if found.is_some() {
        out.words_existing += 1;
      } else {
        let status = status_for_tags(&tags);
        let source = review_source(&item.source_label);
        let note = one_line(&item.gloss_zh);
        let id = format!("note-word:{}", uuid::Uuid::new_v4());
        let raw = format!("| {} | 笔记 | {} | {status} | — | {note} |", one_line(word), request.date);
        tx.execute(
          "INSERT INTO review_word (
             id, ord, line, raw, word, word_norm, issue, added_at, status,
             level, due, note, imported_at, updated_at, deleted, source, verification_status
           ) VALUES (?1, ?2, 1, ?3, ?4, ?5, '笔记', ?6, ?7, NULL, '', ?8, ?9, ?9, 0, ?10, '未查证')",
          params![id, ord, raw, one_line(word), key, request.date, status, note, now, source],
        ).map_err(|error| format!("写入复习词失败：{error}"))?;
        ord += 1;
        if status == "🌱待考察" { out.review_added += 1 } else { out.cold_added += 1 }
        word_id = id;
      }
      out.words_added += 1;
    } else {
      match item.kind.as_str() {
        "fix" => out.fixes_added += 1,
        "rule" => out.rules_added += 1,
        "sentence" => out.sentences_added += 1,
        "habit" => {}, // 习惯走专用命令，不计入笔记首页统计。
        _ => out.tables_added += 1,
      }
    }

    tx.execute(
      "INSERT INTO note_item (id, kind, word_key, word, pos, gloss_zh, gloss_en, senses, register, usage_tip, example, tags,
         headword_only, source_label, source_page, bbox, batch_id, word_id, created_at, updated_at, deleted, section)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, '', ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18, 0, ?19)",
      params![
        format!("note:{}", uuid::Uuid::new_v4()), item.kind, key, word, item.pos.trim(), item.gloss_zh.trim(), item.gloss_en.trim(),
        senses, item.register, item.example.trim(), tags_json, item.headword_only as i64,
        item.source_label.trim(), item.source_page.trim(), item.bbox.trim(), request.batch_id, word_id, now, item.section
      ],
    ).map_err(|error| format!("写入笔记条目失败：{error}"))?;
  }

  for group in &request.groups {
    if !GROUP_KINDS.contains(&group.kind.as_str()) { return Err(format!("不支持的关系类型：{}", group.kind)); }
    let mut members: Vec<GroupMember> = Vec::new();
    let mut keys = BTreeSet::new();
    for member in &group.members {
      let word = member.word.trim();
      if word.is_empty() { continue; }
      let key = normalize_word(word);
      if !keys.insert(key.clone()) { continue; }
      if !REGISTERS.contains(&member.register.as_str()) { return Err(format!("不支持的语体：{}", member.register)); }
      if !ROLES.contains(&member.role.as_str()) { return Err(format!("不支持的分工：{}", member.role)); }
      members.push(GroupMember { word: word.to_string(), word_key: key, register: member.register.clone(), role: member.role.clone() });
    }
    if members.len() < 2 { continue; }
    // 同类、成员相同（不分顺序）的组不新建，只合并来源。
    let found = {
      let mut stmt = tx.prepare("SELECT id, members, source_label, diff_note, merge_log FROM word_group WHERE kind = ?1 AND deleted = 0")
        .map_err(|error| error.to_string())?;
      let rows = stmt.query_map([&group.kind], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?, row.get::<_, String>(4)?)))
        .map_err(|error| error.to_string())?.collect::<rusqlite::Result<Vec<_>>>().map_err(|error| error.to_string())?;
      rows.into_iter().find(|(_, text, _, _, _)| {
        serde_json::from_str::<Vec<GroupMember>>(text)
          .map(|list| list.iter().map(|m| normalize_word(&m.word)).collect::<BTreeSet<_>>() == keys)
          .unwrap_or(false)
      })
    };
    if let Some((id, _, labels, diff, log)) = found {
      let label = group.source_label.trim();
      let diff_in = group.diff_note.trim();
      if !label.is_empty() || !diff_in.is_empty() {
        let mut parts: Vec<&str> = labels.split('；').filter(|part| !part.is_empty()).collect();
        let added_label = !label.is_empty() && !parts.contains(&label);
        if added_label { parts.push(label); }
        let added_diff = diff.is_empty() && !diff_in.is_empty();
        let new_diff = if added_diff { diff_in.to_string() } else { diff };
        // 没追加东西也要记：先追加的那一批撤回时，靠这条知道后面的批次还带着同样的来源。
        let mut records: Vec<MergeRecord> = serde_json::from_str(&log).unwrap_or_default();
        records.push(MergeRecord {
          batch_id: request.batch_id.clone(), label: label.to_string(), diff_note: diff_in.to_string(), added_label, added_diff,
        });
        let log = serde_json::to_string(&records).map_err(|error| error.to_string())?;
        tx.execute("UPDATE word_group SET source_label = ?2, diff_note = ?3, merge_log = ?4, updated_at = ?5 WHERE id = ?1",
          params![id, parts.join("；"), new_diff, log, now]).map_err(|error| format!("合并关系组失败：{error}"))?;
      }
      out.groups_merged += 1;
      continue;
    }
    let members_json = serde_json::to_string(&members).map_err(|error| error.to_string())?;
    tx.execute(
      "INSERT INTO word_group (id, kind, members, diff_note, source_label, batch_id, created_at, updated_at, deleted)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, 0)",
      params![format!("grp:{}", uuid::Uuid::new_v4()), group.kind, members_json, group.diff_note.trim(), group.source_label.trim(), request.batch_id, now],
    ).map_err(|error| format!("写入关系组失败：{error}"))?;
    out.groups_added += 1;
  }

  Ok(out)
}

/// 撤掉某一批合并进别的关系组时追加的来源和区别说明；别的批次也带着同样内容的就保留。
fn revert_group_merges(conn: &Connection, batch_id: &str, now: &str) -> Result<(), String> {
  let rows = {
    let mut stmt = conn.prepare("SELECT id, source_label, diff_note, merge_log FROM word_group WHERE deleted = 0 AND merge_log != '[]'")
      .map_err(|error| error.to_string())?;
    let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?)))
      .map_err(|error| error.to_string())?.collect::<rusqlite::Result<Vec<_>>>().map_err(|error| error.to_string())?;
    rows
  };
  for (id, labels, mut diff, log) in rows {
    let records: Vec<MergeRecord> = serde_json::from_str(&log).map_err(|error| format!("读取关系组合并记录失败：{error}"))?;
    let (mine, mut rest): (Vec<_>, Vec<_>) = records.into_iter().partition(|record| record.batch_id == batch_id);
    if mine.is_empty() { continue; }
    let mut parts: Vec<&str> = labels.split('；').filter(|part| !part.is_empty()).collect();
    for record in &mine {
      if record.added_label {
        match rest.iter_mut().find(|other| other.label == record.label) {
          Some(other) => other.added_label = true,
          None => parts.retain(|part| *part != record.label),
        }
      }
      if record.added_diff {
        match rest.iter_mut().find(|other| !other.diff_note.is_empty()) {
          Some(other) => { other.added_diff = true; diff = other.diff_note.clone(); }
          None => diff.clear(),
        }
      }
    }
    let log = serde_json::to_string(&rest).map_err(|error| error.to_string())?;
    conn.execute("UPDATE word_group SET source_label = ?2, diff_note = ?3, merge_log = ?4, updated_at = ?5 WHERE id = ?1",
      params![id, parts.join("；"), diff, log, now]).map_err(|error| format!("还原关系组失败：{error}"))?;
  }
  Ok(())
}

/// 整批撤回：这批新建的笔记条目、关系组和新建的复习词全部软删除（同步时会传成「已删除」）；
/// 合并进别的批次关系组里的来源 / 区别说明一并还原。
pub fn undo_at(path: &Path, batch_id: &str) -> Result<NoteUndoResult, String> {
  let conn = schema::open(path).map_err(|error| format!("打开词库数据库失败：{error}"))?;
  undo(&conn, batch_id, &Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true))
}

pub fn undo(conn: &Connection, batch_id: &str, now: &str) -> Result<NoteUndoResult, String> {
  if batch_id.trim().is_empty() { return Err("缺少批次编号".into()); }
  let tx = conn.unchecked_transaction().map_err(|error| format!("开启事务失败：{error}"))?;
  let word_ids: Vec<String> = {
    let mut stmt = tx.prepare("SELECT word_id FROM note_item WHERE batch_id = ?1 AND deleted = 0 AND word_id != ''")
      .map_err(|error| error.to_string())?;
    let rows = stmt.query_map([batch_id], |row| row.get::<_, String>(0)).map_err(|error| error.to_string())?
      .collect::<rusqlite::Result<Vec<_>>>().map_err(|error| error.to_string())?;
    rows
  };
  let mut out = NoteUndoResult::default();
  for id in &word_ids {
    out.words += tx.execute("UPDATE review_word SET deleted = 1, updated_at = ?2 WHERE id = ?1 AND deleted = 0", params![id, now])
      .map_err(|error| format!("撤回复习词失败：{error}"))? as i64;
  }
  out.items = tx.execute("UPDATE note_item SET deleted = 1, updated_at = ?2 WHERE batch_id = ?1 AND deleted = 0", params![batch_id, now])
    .map_err(|error| format!("撤回笔记条目失败：{error}"))? as i64;
  out.groups = tx.execute("UPDATE word_group SET deleted = 1, updated_at = ?2 WHERE batch_id = ?1 AND deleted = 0", params![batch_id, now])
    .map_err(|error| format!("撤回关系组失败：{error}"))? as i64;
  revert_group_merges(&tx, batch_id, now)?;
  tx.commit().map_err(|error| format!("提交失败：{error}"))?;
  Ok(out)
}

pub fn list_at(path: &Path, batch_id: Option<&str>) -> Result<NoteListResult, String> {
  if !path.exists() { return Ok(NoteListResult { items: vec![], groups: vec![] }); }
  let conn = schema::open(path).map_err(|error| format!("打开词库数据库失败：{error}"))?;
  list(&conn, batch_id)
}

pub fn list(conn: &Connection, batch_id: Option<&str>) -> Result<NoteListResult, String> {
  let batch = batch_id.unwrap_or("");
  let mut stmt = conn.prepare(
    "SELECT id, kind, word_key, word, pos, gloss_zh, gloss_en, senses, register, usage_tip, example, tags, headword_only,
            source_label, source_page, bbox, batch_id, word_id, extra_synonyms, section
     FROM note_item WHERE deleted = 0 AND kind != 'habit' AND (?1 = '' OR batch_id = ?1) ORDER BY created_at, rowid",
  ).map_err(|error| error.to_string())?;
  let items = stmt.query_map([batch], |row| Ok(NoteItemOut {
    id: row.get(0)?, kind: row.get(1)?, word_key: row.get(2)?, word: row.get(3)?, pos: row.get(4)?, gloss_zh: row.get(5)?,
    gloss_en: row.get(6)?, senses: row.get(7)?, register: row.get(8)?, usage_tip: row.get(9)?, example: row.get(10)?,
    tags: row.get(11)?, headword_only: row.get::<_, i64>(12)? == 1, source_label: row.get(13)?, source_page: row.get(14)?,
    bbox: row.get(15)?, batch_id: row.get(16)?, word_id: row.get(17)?, extra_synonyms: row.get(18)?, section: row.get(19)?,
  })).map_err(|error| error.to_string())?.collect::<rusqlite::Result<Vec<_>>>().map_err(|error| error.to_string())?;
  let mut stmt = conn.prepare(
    "SELECT id, kind, members, diff_note, source_label, batch_id FROM word_group
     WHERE deleted = 0 AND (?1 = '' OR batch_id = ?1) ORDER BY created_at, rowid",
  ).map_err(|error| error.to_string())?;
  let groups = stmt.query_map([batch], |row| Ok(WordGroupOut {
    id: row.get(0)?, kind: row.get(1)?, members: row.get(2)?, diff_note: row.get(3)?, source_label: row.get(4)?, batch_id: row.get(5)?,
  })).map_err(|error| error.to_string())?.collect::<rusqlite::Result<Vec<_>>>().map_err(|error| error.to_string())?;
  Ok(NoteListResult { items, groups })
}

// ───────────────────────── 125：我的记笔记习惯 ─────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NoteHabitOut {
  pub id: String,
  pub text: String,
  pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteHabitSaveRequest {
  #[serde(default)]
  pub id: String,
  pub text: String,
}

fn habit_text(text: &str) -> Result<&str, String> {
  let text = text.trim();
  if text.is_empty() { return Err("习惯不能为空".into()); }
  if text.chars().count() > 300 { return Err("习惯最多 300 字".into()); }
  Ok(text)
}

pub fn habits_at(path: &Path) -> Result<Vec<NoteHabitOut>, String> {
  if !path.exists() { return Ok(vec![]); }
  habits(&open_db(path)?)
}

pub fn habits(conn: &Connection) -> Result<Vec<NoteHabitOut>, String> {
  let mut stmt = conn.prepare(
    "SELECT id, word, created_at FROM note_item WHERE kind = 'habit' AND deleted = 0 ORDER BY created_at, rowid",
  ).map_err(|e| e.to_string())?;
  let rows = stmt.query_map([], |row| Ok(NoteHabitOut { id: row.get(0)?, text: row.get(1)?, created_at: row.get(2)? }))
    .map_err(|e| e.to_string())?.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?;
  Ok(rows)
}

pub fn save_habit_at(path: &Path, request: NoteHabitSaveRequest) -> Result<NoteHabitOut, String> {
  save_habit(&open_db(path)?, request, &now_text())
}

pub fn save_habit(conn: &Connection, request: NoteHabitSaveRequest, now: &str) -> Result<NoteHabitOut, String> {
  let text = habit_text(&request.text)?.to_string();
  if request.id.is_empty() {
    let id = format!("note:{}", uuid::Uuid::new_v4());
    conn.execute(
      "INSERT INTO note_item (id, kind, word_key, word, created_at, updated_at, deleted, source_label)
       VALUES (?1, 'habit', ?2, ?3, ?4, ?4, 0, '我的记笔记习惯')",
      params![id, normalize_word(&text), text, now],
    ).map_err(|e| format!("保存记笔记习惯失败：{e}"))?;
    Ok(NoteHabitOut { id, text, created_at: now.to_string() })
  } else {
    let created_at = conn.query_row(
      "SELECT created_at FROM note_item WHERE id = ?1 AND kind = 'habit' AND deleted = 0", [&request.id], |row| row.get::<_, String>(0),
    ).map_err(|_| "找不到这条记笔记习惯（可能已删除）".to_string())?;
    conn.execute(
      "UPDATE note_item SET word = ?2, word_key = ?3, updated_at = ?4 WHERE id = ?1 AND kind = 'habit' AND deleted = 0",
      params![request.id, text, normalize_word(&text), now],
    ).map_err(|e| format!("保存记笔记习惯失败：{e}"))?;
    Ok(NoteHabitOut { id: request.id, text, created_at })
  }
}

pub fn delete_habit_at(path: &Path, id: &str) -> Result<(), String> {
  delete_habit(&open_db(path)?, id, &now_text())
}

pub fn delete_habit(conn: &Connection, id: &str, now: &str) -> Result<(), String> {
  let changed = conn.execute(
    "UPDATE note_item SET deleted = 1, updated_at = ?2 WHERE id = ?1 AND kind = 'habit' AND deleted = 0",
    params![id, now],
  ).map_err(|e| format!("删除记笔记习惯失败：{e}"))?;
  if changed == 0 { return Err("找不到这条记笔记习惯（可能已删除）".into()); }
  Ok(())
}

// ───────────────────────── 116：就地修改、替换提醒、区别说明 ─────────────────────────

/// 改一条笔记条目；没给的字段保持原样。
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct NoteItemPatch {
  pub id: String,
  pub register: Option<String>,
  pub usage_tip: Option<String>,
  pub gloss_zh: Option<String>,
  pub senses: Option<String>,
  pub tags: Option<Vec<String>>,
}

/// AI 批量给的一个词的结果。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteTipIn {
  pub item_id: String,
  #[serde(default)]
  pub usage_tip: String,
  #[serde(default)]
  pub extra_synonyms: Vec<String>,
}

/// 改关系组的成员（id 为空 = 新建一组）。成员少于 2 个时这组软删除。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupSaveRequest {
  #[serde(default)]
  pub id: String,
  pub kind: String,
  pub members: Vec<GroupMember>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupDiffRequest {
  pub id: String,
  pub diff_note: String,
  /// AI 填的用 true：用户已经写了就不覆盖。
  #[serde(default)]
  pub only_if_empty: bool,
}

fn now_text() -> String {
  Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn open_db(path: &Path) -> Result<Connection, String> {
  schema::open(path).map_err(|error| format!("打开词库数据库失败：{error}"))
}

/// 把某个词的语体同步到所有含它的关系组里，免得条目和组各说各话。
fn spread_register(conn: &Connection, key: &str, register: &str, now: &str) -> Result<(), String> {
  let rows = {
    let mut stmt = conn.prepare("SELECT id, members FROM word_group WHERE deleted = 0").map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
      .map_err(|e| e.to_string())?.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?;
    rows
  };
  for (id, text) in rows {
    let Ok(mut members) = serde_json::from_str::<Vec<GroupMember>>(&text) else { continue };
    let mut changed = false;
    for member in &mut members {
      if normalize_word(&member.word) == key && member.register != register {
        member.register = register.to_string();
        changed = true;
      }
    }
    if changed {
      let json = serde_json::to_string(&members).map_err(|e| e.to_string())?;
      conn.execute("UPDATE word_group SET members = ?2, updated_at = ?3 WHERE id = ?1", params![id, json, now])
        .map_err(|e| format!("更新关系组语体失败：{e}"))?;
    }
  }
  Ok(())
}

pub fn update_item(conn: &Connection, patch: NoteItemPatch, now: &str) -> Result<(), String> {
  let tx = conn.unchecked_transaction().map_err(|e| format!("开启事务失败：{e}"))?;
  let key: String = tx.query_row("SELECT word_key FROM note_item WHERE id = ?1 AND deleted = 0", [&patch.id], |r| r.get(0))
    .map_err(|_| "找不到这条笔记（可能已被撤回）".to_string())?;
  let set = |column: &str, value: &str| -> Result<(), String> {
    tx.execute(&format!("UPDATE note_item SET {column} = ?2, updated_at = ?3 WHERE id = ?1"), params![patch.id, value, now])
      .map(|_| ()).map_err(|e| format!("保存笔记失败：{e}"))
  };
  if let Some(register) = &patch.register {
    if !REGISTERS.contains(&register.as_str()) { return Err(format!("不支持的语体：{register}")); }
    set("register", register)?;
    spread_register(&tx, &key, register, now)?;
  }
  if let Some(tip) = &patch.usage_tip {
    if tip.chars().count() > 500 { return Err("替换提醒太长（最多 500 字）".into()); }
    set("usage_tip", tip.trim())?;
  }
  if let Some(gloss) = &patch.gloss_zh {
    if gloss.chars().count() > 300 { return Err("中文释义太长（最多 300 字）".into()); }
    set("gloss_zh", gloss.trim())?;
  }
  if let Some(senses) = &patch.senses {
    if !valid_json_array(senses) { return Err("多义项不是 JSON 数组".into()); }
    set("senses", senses)?;
  }
  if let Some(tags) = &patch.tags {
    let tags: Vec<String> = tags.iter().map(|t| clean_tag(t)).filter(|t| !t.is_empty()).collect();
    set("tags", &serde_json::to_string(&tags).map_err(|e| e.to_string())?)?;
  }
  tx.commit().map_err(|e| format!("提交失败：{e}"))
}

/// 把冷库中的笔记词改为待考察，后续直接走现有首考和复习状态流程。
pub fn add_to_review(conn: &Connection, note_item_id: &str, now: &str) -> Result<(), String> {
  let word_id: String = conn.query_row(
    "SELECT word_id FROM note_item WHERE id = ?1 AND kind = 'word' AND deleted = 0",
    [note_item_id], |row| row.get(0),
  ).map_err(|_| "找不到这条笔记词（可能已被撤回）".to_string())?;
  if word_id.is_empty() { return Err("这条笔记没有关联复习词，暂时不能加入复习".into()); }
  let changed = conn.execute(
    "UPDATE review_word SET status = '🌱待考察', level = NULL, due = '', updated_at = ?2
     WHERE id = ?1 AND deleted = 0 AND status = '🧊冷库'",
    params![word_id, now],
  ).map_err(|error| format!("加入复习失败：{error}"))?;
  if changed == 0 { return Err("这个词已不在冷库中，请刷新后再试".into()); }
  Ok(())
}

/// 写 AI 批量结果：替换提醒和补充近义词都只填空着的，不覆盖用户改过的内容。返回写进了提醒的条数。
pub fn apply_tips(conn: &Connection, tips: &[NoteTipIn], now: &str) -> Result<i64, String> {
  let tx = conn.unchecked_transaction().map_err(|e| format!("开启事务失败：{e}"))?;
  let mut filled = 0;
  for tip in tips {
    let text = tip.usage_tip.trim();
    if !text.is_empty() {
      filled += tx.execute("UPDATE note_item SET usage_tip = ?2, updated_at = ?3 WHERE id = ?1 AND deleted = 0 AND usage_tip = ''",
        params![tip.item_id, text, now]).map_err(|e| format!("保存替换提醒失败：{e}"))? as i64;
    }
    let extras: Vec<&str> = tip.extra_synonyms.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).take(3).collect();
    if !extras.is_empty() {
      let json = serde_json::to_string(&extras).map_err(|e| e.to_string())?;
      tx.execute("UPDATE note_item SET extra_synonyms = ?2, updated_at = ?3 WHERE id = ?1 AND deleted = 0 AND extra_synonyms IN ('', '[]')",
        params![tip.item_id, json, now]).map_err(|e| format!("保存补充近义词失败：{e}"))?;
    }
  }
  tx.commit().map_err(|e| format!("提交失败：{e}"))?;
  Ok(filled)
}

pub fn save_group(conn: &Connection, request: GroupSaveRequest, now: &str) -> Result<(), String> {
  if !GROUP_KINDS.contains(&request.kind.as_str()) { return Err(format!("不支持的关系类型：{}", request.kind)); }
  let mut members: Vec<GroupMember> = Vec::new();
  let mut keys = BTreeSet::new();
  for member in &request.members {
    let word = member.word.trim();
    if word.is_empty() { continue; }
    if word.chars().count() > 200 { return Err("词不能超过 200 个字符".into()); }
    if !REGISTERS.contains(&member.register.as_str()) { return Err(format!("不支持的语体：{}", member.register)); }
    if !ROLES.contains(&member.role.as_str()) { return Err(format!("不支持的分工：{}", member.role)); }
    let key = normalize_word(word);
    if !keys.insert(key.clone()) { continue; }
    members.push(GroupMember { word: word.to_string(), word_key: key, register: member.register.clone(), role: member.role.clone() });
  }
  let json = serde_json::to_string(&members).map_err(|e| e.to_string())?;
  let tx = conn.unchecked_transaction().map_err(|e| format!("开启事务失败：{e}"))?;
  // 改之前组里就有的词：只有它们能被改成「没标」。新加进来又没选语体的词，不能把它自己条目上的语体清掉。
  let before: BTreeSet<String> = tx.query_row("SELECT members FROM word_group WHERE id = ?1", [&request.id], |r| r.get::<_, String>(0))
    .ok()
    .and_then(|text| serde_json::from_str::<Vec<GroupMember>>(&text).ok())
    .map(|list| list.iter().map(|m| normalize_word(&m.word)).collect())
    .unwrap_or_default();
  if request.id.is_empty() {
    if members.len() < 2 { return Err("至少要有两个词才能成组".into()); }
    tx.execute(
      "INSERT INTO word_group (id, kind, members, diff_note, source_label, batch_id, created_at, updated_at, deleted)
       VALUES (?1, ?2, ?3, '', '手动添加', 'manual', ?4, ?4, 0)",
      params![format!("grp:{}", uuid::Uuid::new_v4()), request.kind, json, now],
    ).map_err(|e| format!("新建关系组失败：{e}"))?;
  } else {
    let deleted = (members.len() < 2) as i64;
    let changed = tx.execute("UPDATE word_group SET members = ?2, deleted = ?3, updated_at = ?4 WHERE id = ?1 AND deleted = 0",
      params![request.id, json, deleted, now]).map_err(|e| format!("保存关系组失败：{e}"))?;
    if changed == 0 { return Err("找不到这个关系组（可能已被撤回）".into()); }
  }
  // 组里改了某个词的语体，而这个词自己有笔记条目：条目跟着改。
  for member in &members {
    if member.register.is_empty() && !before.contains(&member.word_key) { continue; }
    let changed = tx.execute("UPDATE note_item SET register = ?2, updated_at = ?3 WHERE kind = 'word' AND word_key = ?1 AND deleted = 0 AND register != ?2",
      params![member.word_key, member.register, now]).map_err(|e| format!("更新词的语体失败：{e}"))?;
    if changed > 0 { spread_register(&tx, &member.word_key, &member.register, now)?; }
  }
  tx.commit().map_err(|e| format!("提交失败：{e}"))
}

pub fn save_diff(conn: &Connection, request: GroupDiffRequest, now: &str) -> Result<(), String> {
  if request.diff_note.chars().count() > 1000 { return Err("区别说明太长（最多 1000 字）".into()); }
  let exists: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM word_group WHERE id = ?1 AND deleted = 0)", [&request.id], |r| r.get(0))
    .map_err(|e| e.to_string())?;
  if !exists { return Err("找不到这个关系组（可能已被撤回）".into()); }
  conn.execute(
    "UPDATE word_group SET diff_note = ?2, updated_at = ?3 WHERE id = ?1 AND (?4 = 0 OR diff_note = '')",
    params![request.id, request.diff_note.trim(), now, request.only_if_empty as i64],
  ).map_err(|e| format!("保存区别说明失败：{e}"))?;
  Ok(())
}

pub fn update_item_at(path: &Path, patch: NoteItemPatch) -> Result<(), String> {
  update_item(&open_db(path)?, patch, &now_text())
}

pub fn add_to_review_at(path: &Path, note_item_id: &str) -> Result<(), String> {
  add_to_review(&open_db(path)?, note_item_id, &now_text())
}

pub fn apply_tips_at(path: &Path, tips: &[NoteTipIn]) -> Result<i64, String> {
  apply_tips(&open_db(path)?, tips, &now_text())
}

pub fn save_group_at(path: &Path, request: GroupSaveRequest) -> Result<(), String> {
  save_group(&open_db(path)?, request, &now_text())
}

pub fn save_diff_at(path: &Path, request: GroupDiffRequest) -> Result<(), String> {
  save_diff(&open_db(path)?, request, &now_text())
}

// ───────────────────────── 119：说明书段落归类 ─────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSectionIn {
  pub item_id: String,
  pub section: String,
}

/// 写段落归类。only_if_empty（AI 批量结果）只填还没归类过的，不覆盖用户手动改过的。返回实际改了几条。
pub fn set_sections(conn: &Connection, list: &[NoteSectionIn], only_if_empty: bool, now: &str) -> Result<i64, String> {
  let tx = conn.unchecked_transaction().map_err(|e| format!("开启事务失败：{e}"))?;
  let mut changed = 0;
  for entry in list {
    if !SECTIONS.contains(&entry.section.as_str()) { return Err(format!("不支持的段落：{}", entry.section)); }
    changed += tx.execute(
      "UPDATE note_item SET section = ?2, updated_at = ?3 WHERE id = ?1 AND deleted = 0 AND (?4 = 0 OR section = '') AND section != ?2",
      params![entry.item_id, entry.section, now, only_if_empty as i64],
    ).map_err(|e| format!("保存段落归类失败：{e}"))? as i64;
  }
  tx.commit().map_err(|e| format!("提交失败：{e}"))?;
  Ok(changed)
}

pub fn set_sections_at(path: &Path, list: &[NoteSectionIn], only_if_empty: bool) -> Result<i64, String> {
  set_sections(&open_db(path)?, list, only_if_empty, &now_text())
}

// ───────────────────────── 原图（不同步）─────────────────────────

fn pages_dir(db_path: &Path) -> PathBuf {
  db_path.parent().unwrap_or_else(|| Path::new(".")).join("note-pages")
}

/// 文件名只允许字母数字 - _ 和 .jpg，避免写到目录外面。
fn safe_page_name(name: &str) -> Result<&str, String> {
  let stem = name.strip_suffix(".jpg").ok_or("原图文件名必须以 .jpg 结尾")?;
  if stem.is_empty() || stem.len() > 80 || !stem.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
    return Err("原图文件名不合法".into());
  }
  Ok(name)
}

pub fn page_save_at(db_path: &Path, name: &str, data: &[u8]) -> Result<(), String> {
  let name = safe_page_name(name)?;
  if data.is_empty() || data.len() > 20 * 1024 * 1024 { return Err("原图大小不合法".into()); }
  let dir = pages_dir(db_path);
  fs::create_dir_all(&dir).map_err(|error| format!("创建原图目录失败：{error}"))?;
  fs::write(dir.join(name), data).map_err(|error| format!("保存原图失败：{error}"))
}

/// 本机没有这张原图（比如是别的设备录入的）返回 None。
pub fn page_load_at(db_path: &Path, name: &str) -> Result<Option<Vec<u8>>, String> {
  let name = safe_page_name(name)?;
  match fs::read(pages_dir(db_path).join(name)) {
    Ok(bytes) => Ok(Some(bytes)),
    Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
    Err(error) => Err(format!("读取原图失败：{error}")),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    schema::migrate(&conn).unwrap();
    conn
  }

  fn item(word: &str, tags: &[&str]) -> NoteItemIn {
    NoteItemIn {
      kind: "word".into(), word: word.into(), pos: String::new(), gloss_zh: "中文".into(), gloss_en: String::new(),
      senses: "[]".into(), register: "正式".into(), example: String::new(), tags: tags.iter().map(|t| t.to_string()).collect(),
      headword_only: false, source_label: "12.3.pdf 第 2 页".into(), source_page: String::new(), bbox: String::new(),
      section: String::new(),
    }
  }

  #[test]
  fn fixes_and_rules_are_deduped_and_stay_out_of_review() {
    let conn = db();
    let entry = |kind: &str, word: &str, revised: &str| {
      let mut i = item(word, &[]);
      i.kind = kind.into();
      i.gloss_en = revised.into();
      i.gloss_zh.clear();
      i.register.clear();
      i
    };
    let batch = |id: &str| {
      let mut req = request(id);
      req.groups.clear();
      req.items = vec![
        entry("fix", "speaking of", "regarding / in terms of"),
        entry("fix", "for the sake of", "for"),
        entry("rule", "Good vocabulary range but need to put priority on clarity", ""),
      ];
      req
    };
    let first = ingest(&conn, batch("b1"), "t").unwrap();
    assert_eq!((first.fixes_added, first.rules_added, first.words_added, first.tables_added), (2, 1, 0, 0));
    let second = ingest(&conn, batch("b2"), "t").unwrap();
    assert_eq!((second.fixes_added, second.rules_added, second.skipped), (0, 0, 3));
    // 同一个错法、另一种改法：另记一条
    let mut other = batch("b3");
    other.items = vec![entry("fix", "speaking of", "concerning")];
    assert_eq!(ingest(&conn, other, "t").unwrap().fixes_added, 1);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM review_word"), 0);
    let mut bad = batch("b4");
    bad.items = vec![entry("fix", "easily", " ")];
    assert!(ingest(&conn, bad, "t").is_err());
  }

  /// 前端解析 11.24.pdf 第 12 页假返回得到的入库请求（app/test-partc-119.mjs 核对它没过期）。
  #[test]
  fn essay_request_from_frontend_is_stored_once() {
    let conn = db();
    let load = || serde_json::from_str::<NoteIngestRequest>(include_str!("../../../dev/fixtures/vocab/partc-119-request.json")).unwrap();
    let first = ingest(&conn, load(), "t").unwrap();
    assert_eq!((first.fixes_added, first.rules_added), (4, 1));
    let mut again = load();
    again.batch_id = "batch-again".into();
    assert_eq!(ingest(&conn, again, "t").unwrap().skipped, 5);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM note_item WHERE kind = 'fix' AND deleted = 0"), 4);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM note_item WHERE kind = 'rule' AND deleted = 0"), 1);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM review_word"), 0);
  }

  #[test]
  fn sections_fill_once_and_manual_change_wins() {
    let conn = db();
    ingest(&conn, request("b1"), "t").unwrap();
    let id = list(&conn, None).unwrap().items[0].id.clone();
    let set = |section: &str| vec![NoteSectionIn { item_id: id.clone(), section: section.into() }];
    let read = || list(&conn, None).unwrap().items[0].section.clone();
    assert_eq!(read(), "");
    assert_eq!(set_sections(&conn, &set("材料设计"), true, "t1").unwrap(), 1);
    assert_eq!(set_sections(&conn, &set("衔接"), true, "t2").unwrap(), 0);
    assert_eq!(read(), "材料设计");
    assert_eq!(set_sections(&conn, &set("衔接"), false, "t3").unwrap(), 1);
    assert_eq!(read(), "衔接");
    assert!(set_sections(&conn, &set("乱写"), false, "t4").is_err());
  }

  fn group(kind: &str, words: &[&str]) -> NoteGroupIn {
    NoteGroupIn {
      kind: kind.into(), diff_note: String::new(), source_label: "12.3.pdf 第 2 页".into(),
      members: words.iter().map(|w| GroupMember { word: w.to_string(), word_key: String::new(), register: String::new(), role: String::new() }).collect(),
    }
  }

  fn request(batch: &str) -> NoteIngestRequest {
    NoteIngestRequest {
      batch_id: batch.into(), date: "2026-12-03".into(),
      items: vec![item("layout", &["#期末语料收集"]), item("stagnate", &[]), {
        let mut headword = item("fulfil", &[]);
        headword.headword_only = true;
        headword.gloss_zh.clear();
        headword
      }],
      groups: vec![group("同形", &["dedicate", "dictate", "detect"]), group("易混", &["bulky", "chunky"])],
    }
  }

  fn count(conn: &Connection, sql: &str) -> i64 { conn.query_row(sql, [], |row| row.get(0)).unwrap() }

  #[test]
  fn tags_decide_review_or_cold() {
    assert_eq!(status_for_tags(&["#好东西".to_string()]), "🌱待考察");
    assert_eq!(status_for_tags(&["同义替换".to_string()]), "🌱待考察");
    assert_eq!(status_for_tags(&["#同形".to_string()]), "🧊冷库");
    assert_eq!(status_for_tags(&[]), "🧊冷库");
  }

  #[test]
  fn ingest_is_idempotent_and_sets_statuses() {
    let conn = db();
    let first = ingest(&conn, request("b1"), "2026-12-03T00:00:00Z").unwrap();
    assert_eq!((first.words_added, first.review_added, first.cold_added, first.groups_added), (3, 1, 2, 2));
    let status = |w: &str| conn.query_row("SELECT status FROM review_word WHERE word_norm = ?1", [w], |r| r.get::<_, String>(0)).unwrap();
    assert_eq!(status("layout"), "🌱待考察");
    assert_eq!(status("stagnate"), "🧊冷库");
    assert_eq!(conn.query_row("SELECT headword_only FROM note_item WHERE word_key = 'fulfil'", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
    // 同一份再导入一次：数量不变（第二批 id 不同，也不新建）
    let second = ingest(&conn, request("b2"), "2026-12-03T00:00:01Z").unwrap();
    assert_eq!((second.words_added, second.skipped, second.groups_added, second.groups_merged), (0, 3, 0, 2));
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM note_item WHERE deleted = 0"), 3);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM word_group WHERE deleted = 0"), 2);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM review_word WHERE deleted = 0"), 3);
  }

  #[test]
  fn cold_note_can_be_added_to_review() {
    let conn = db();
    ingest(&conn, request("b1"), "2026-12-03T00:00:00Z").unwrap();
    let id: String = conn.query_row("SELECT id FROM note_item WHERE word_key = 'stagnate'", [], |row| row.get(0)).unwrap();
    conn.execute("UPDATE review_word SET due = '2026-12-01', level = 2 WHERE word_norm = 'stagnate'", []).unwrap();
    add_to_review(&conn, &id, "2026-12-03T00:00:01Z").unwrap();
    let state: (String, Option<i64>, String) = conn.query_row(
      "SELECT status, level, due FROM review_word WHERE word_norm = 'stagnate'", [],
      |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).unwrap();
    assert_eq!(state, ("🌱待考察".into(), None, String::new()));
    assert!(add_to_review(&conn, &id, "later").unwrap_err().contains("不在冷库"));
  }

  #[test]
  fn group_with_same_members_in_other_order_is_merged_with_source() {
    let conn = db();
    let mut req = request("b1");
    req.items.clear();
    ingest(&conn, req.clone(), "t").unwrap();
    let mut again = request("b2");
    again.items.clear();
    again.groups = vec![{
      let mut g = group("易混", &["chunky", "bulky"]);
      g.source_label = "11.24.pdf 第 3 页".into();
      g
    }];
    let result = ingest(&conn, again, "t").unwrap();
    assert_eq!((result.groups_added, result.groups_merged), (0, 1));
    let label: String = conn.query_row("SELECT source_label FROM word_group WHERE kind = '易混'", [], |r| r.get(0)).unwrap();
    assert!(label.contains("12.3.pdf 第 2 页") && label.contains("11.24.pdf 第 3 页"), "{label}");
  }

  #[test]
  fn undo_restores_merged_group_source_and_diff() {
    let conn = db();
    // 一批只带一个「易混」组
    let only = |batch: &str, label: &str, diff: &str| {
      let mut req = request(batch);
      req.items.clear();
      let mut g = group("易混", &["bulky", "chunky"]);
      g.source_label = label.into();
      g.diff_note = diff.into();
      req.groups = vec![g];
      req
    };
    let state = || conn.query_row("SELECT source_label, diff_note, deleted FROM word_group", [],
      |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))).unwrap();
    let is = |label: &str, diff: &str| assert_eq!(state(), (label.to_string(), diff.to_string(), 0));
    ingest(&conn, only("a", "甲", ""), "t").unwrap();
    ingest(&conn, only("b", "乙", "乙的区别"), "t").unwrap();
    is("甲；乙", "乙的区别");
    undo(&conn, "b", "t2").unwrap();
    is("甲", "");
    // c、d 带同一个来源：撤掉先追加的 c，来源还在（d 也带着）；再撤 d 才消失
    ingest(&conn, only("c", "丙", "丙的区别"), "t").unwrap();
    ingest(&conn, only("d", "丙", "丁的区别"), "t").unwrap();
    undo(&conn, "c", "t3").unwrap();
    is("甲；丙", "丁的区别");
    undo(&conn, "d", "t4").unwrap();
    is("甲", "");
    // 和建组那批同名的来源，撤回后来的批次不能把它删掉
    ingest(&conn, only("e", "甲", ""), "t").unwrap();
    undo(&conn, "e", "t5").unwrap();
    is("甲", "");
  }

  #[test]
  fn existing_review_word_is_not_duplicated() {
    let conn = db();
    ingest(&conn, request("b1"), "t").unwrap();
    undo(&conn, "b1", "t").unwrap();
    // 撤回后再录：重新新建
    let again = ingest(&conn, request("b3"), "t").unwrap();
    assert_eq!(again.words_added, 3);
    // 词库里已有同词：不新建复习词，只补 note_item
    let mut req = request("b4");
    req.items = vec![item("novel", &[])];
    req.groups.clear();
    ingest(&conn, req.clone(), "t").unwrap();
    undo(&conn, "b4", "t").unwrap();
    conn.execute("UPDATE review_word SET deleted = 0 WHERE word_norm = 'novel'", []).unwrap();
    let r = ingest(&conn, req, "t").unwrap();
    assert_eq!((r.words_existing, r.review_added, r.cold_added), (1, 0, 0));
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM review_word WHERE word_norm = 'novel'"), 1);
  }

  #[test]
  fn headword_only_is_filled_in_later() {
    let conn = db();
    let mut req = request("b1");
    req.groups.clear();
    ingest(&conn, req, "t").unwrap();
    let mut full = request("b2");
    full.groups.clear();
    full.items = vec![{ let mut i = item("fulfil", &["好东西"]); i.gloss_zh = "履行".into(); i }];
    ingest(&conn, full, "t").unwrap();
    let (zh, head): (String, i64) = conn.query_row("SELECT gloss_zh, headword_only FROM note_item WHERE word_key = 'fulfil'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!((zh.as_str(), head), ("履行", 0));
  }

  #[test]
  fn undo_removes_the_whole_batch_only() {
    let conn = db();
    ingest(&conn, request("b1"), "t").unwrap();
    let mut other = request("b2");
    other.items = vec![item("other", &[])];
    other.groups.clear();
    ingest(&conn, other, "t").unwrap();
    let result = undo(&conn, "b1", "t").unwrap();
    assert_eq!((result.items, result.words, result.groups), (3, 3, 2));
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM note_item WHERE deleted = 0"), 1);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM word_group WHERE deleted = 0"), 0);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM review_word WHERE deleted = 0"), 1);
    assert_eq!(list(&conn, Some("b1")).unwrap().items.len(), 0);
  }

  #[test]
  fn habits_crud_length_filter_and_sync_kind() {
    let conn = db();
    let saved = save_habit(&conn, NoteHabitSaveRequest { id: String::new(), text: " 箭头两边同根时记成词族 ".into() }, "2026-12-04T01:00:00Z").unwrap();
    assert_eq!(saved.text, "箭头两边同根时记成词族");
    assert!(list(&conn, None).unwrap().items.is_empty(), "普通笔记查询不含 habit");
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM review_word"), 0, "习惯不进复习");

    let changed = save_habit(&conn, NoteHabitSaveRequest { id: saved.id.clone(), text: "树状图根上的词记成升级词".into() }, "2026-12-04T02:00:00Z").unwrap();
    assert_eq!(changed.created_at, saved.created_at);
    assert_eq!(habits(&conn).unwrap()[0].text, "树状图根上的词记成升级词");
    let too_long = "习".repeat(301);
    assert!(save_habit(&conn, NoteHabitSaveRequest { id: saved.id.clone(), text: too_long }, "2026-12-04T03:00:00Z").unwrap_err().contains("300"));
    assert_eq!(habits(&conn).unwrap()[0].text, "树状图根上的词记成升级词", "拒绝超长后不覆盖原文");

    super::super::sync::mark_all_dirty(&conn).unwrap();
    let changes = super::super::sync::collect(&conn, 2000).unwrap();
    let exported = changes.iter().find(|change| change.table == "note_item" && change.id == saved.id).unwrap();
    assert_eq!(exported.data.as_ref().unwrap()["kind"], "habit");
    assert_eq!(exported.data.as_ref().unwrap()["word"], "树状图根上的词记成升级词");

    delete_habit(&conn, &saved.id, "2026-12-04T04:00:00Z").unwrap();
    assert!(habits(&conn).unwrap().is_empty());
    assert_eq!(conn.query_row("SELECT deleted FROM note_item WHERE id = ?1", [&saved.id], |row| row.get::<_, i64>(0)).unwrap(), 1, "删除是软删除");
    assert!(delete_habit(&conn, &saved.id, "2026-12-04T05:00:00Z").is_err());
  }

  #[test]
  fn rejects_bad_input() {
    let conn = db();
    let mut bad = request("b1");
    bad.items[0].kind = "weird".into();
    assert!(ingest(&conn, bad, "t").is_err());
    let mut bad = request("b1");
    bad.groups[0].kind = "weird".into();
    assert!(ingest(&conn, bad, "t").is_err());
    let mut bad = request("b1");
    bad.items[0].senses = "not json".into();
    assert!(ingest(&conn, bad, "t").is_err());
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM note_item"), 0);
  }

  #[test]
  fn edits_tips_and_groups() {
    let conn = db();
    let mut req = request("b1");
    req.items = vec![item("cease", &["好东西"])];
    req.groups = vec![group("近义", &["cease", "stop", "end"]), group("易混", &["bulky", "chunky"])];
    ingest(&conn, req, "t").unwrap();
    let id = list(&conn, None).unwrap().items[0].id.clone();
    let tip = |text: &str| NoteTipIn { item_id: id.clone(), usage_tip: text.into(), extra_synonyms: vec!["halt".into(), " ".into(), "discontinue".into()] };
    assert_eq!(apply_tips(&conn, &[tip("后接 to do 或名词")], "t1").unwrap(), 1);
    // 已有内容：AI 结果不覆盖
    assert_eq!(apply_tips(&conn, &[tip("别的")], "t2").unwrap(), 0);
    let one = |conn: &Connection| list(conn, None).unwrap().items[0].clone();
    assert_eq!(one(&conn).usage_tip, "后接 to do 或名词");
    assert_eq!(one(&conn).extra_synonyms, r#"["halt","discontinue"]"#);
    update_item(&conn, NoteItemPatch { id: id.clone(), usage_tip: Some("自己改的".into()), register: Some("中性".into()), tags: Some(vec!["#新标签".into()]), ..Default::default() }, "t3").unwrap();
    assert_eq!((one(&conn).usage_tip.as_str(), one(&conn).register.as_str(), one(&conn).tags.as_str()), ("自己改的", "中性", r#"["新标签"]"#));
    // 语体同步进了近义组
    let near = list(&conn, None).unwrap().groups.into_iter().find(|g| g.kind == "近义").unwrap();
    assert!(near.members.contains(r#""word":"cease","word_key":"cease","register":"中性""#), "{}", near.members);
    // 改组成员；组里改语体会带回条目
    let member = |w: &str, r: &str| GroupMember { word: w.into(), word_key: String::new(), register: r.into(), role: String::new() };
    save_group(&conn, GroupSaveRequest { id: near.id.clone(), kind: "近义".into(), members: vec![member("cease", "正式"), member("halt", "口语")] }, "t4").unwrap();
    assert_eq!(one(&conn).register, "正式");
    // 新建一组时把已有语体的词按「没标」加进来，不能清掉它的语体
    save_group(&conn, GroupSaveRequest { id: String::new(), kind: "词族".into(), members: vec![member("cease", ""), member("cessation", "")] }, "t4b").unwrap();
    assert_eq!(one(&conn).register, "正式");
    // 区别说明：AI 只填空的
    let confusable = list(&conn, None).unwrap().groups.into_iter().find(|g| g.kind == "易混").unwrap().id;
    let diff = |text: &str, only: bool| GroupDiffRequest { id: confusable.clone(), diff_note: text.into(), only_if_empty: only };
    save_diff(&conn, diff("体积 vs 厚实", true), "t5").unwrap();
    save_diff(&conn, diff("AI 又说", true), "t6").unwrap();
    let read = || list(&conn, None).unwrap().groups.into_iter().find(|g| g.id == confusable).unwrap().diff_note;
    assert_eq!(read(), "体积 vs 厚实");
    save_diff(&conn, diff("我改的", false), "t7").unwrap();
    assert_eq!(read(), "我改的");
    // 只剩一个词：组删掉
    save_group(&conn, GroupSaveRequest { id: near.id.clone(), kind: "近义".into(), members: vec![member("cease", "正式")] }, "t8").unwrap();
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM word_group WHERE kind = '近义' AND deleted = 0"), 0);
    assert!(update_item(&conn, NoteItemPatch { id: "没有".into(), ..Default::default() }, "t9").is_err());
  }

  #[test]
  fn group_role_survives_save_group_and_spread_register() {
    let conn = db();
    let member = |w: &str, r: &str, role: &str| GroupMember { word: w.into(), word_key: String::new(), register: r.into(), role: role.into() };
    let mut req = request("b1");
    req.items = vec![item("cease", &["好东西"])];
    req.groups = vec![NoteGroupIn { kind: "近义".into(), diff_note: String::new(), source_label: String::new(), members: vec![member("cease", "", "升级词"), member("stop", "", "原说法")] }];
    ingest(&conn, req, "t").unwrap();
    let read = || serde_json::from_str::<Vec<GroupMember>>(&list(&conn, None).unwrap().groups[0].members).unwrap();
    let roles = || read().iter().map(|m| (m.word.clone(), m.role.clone())).collect::<Vec<_>>();
    let expect = |list: &[(&str, &str)]| list.iter().map(|(w, r)| (w.to_string(), r.to_string())).collect::<Vec<_>>();
    assert_eq!(roles(), expect(&[("cease", "升级词"), ("stop", "原说法")]));
    let group_id = list(&conn, None).unwrap().groups[0].id.clone();
    save_group(&conn, GroupSaveRequest { id: group_id.clone(), kind: "近义".into(), members: vec![member("cease", "正式", "升级词"), member("stop", "口语", "原说法"), member("end", "", "原说法")] }, "t2").unwrap();
    assert_eq!(roles(), expect(&[("cease", "升级词"), ("stop", "原说法"), ("end", "原说法")]));
    // 改条目语体会走 spread_register 重写成员
    let id = list(&conn, None).unwrap().items[0].id.clone();
    update_item(&conn, NoteItemPatch { id, register: Some("中性".into()), ..Default::default() }, "t3").unwrap();
    assert_eq!(read()[0].register, "中性");
    assert_eq!(roles(), expect(&[("cease", "升级词"), ("stop", "原说法"), ("end", "原说法")]));
    assert!(save_group(&conn, GroupSaveRequest { id: group_id, kind: "近义".into(), members: vec![member("cease", "", "乱写"), member("stop", "", "")] }, "t4").is_err());
  }

  #[test]
  fn old_members_json_without_role_still_reads() {
    let old = r#"[{"word":"cease","word_key":"cease","register":"正式"},{"word":"stop"}]"#;
    let members: Vec<GroupMember> = serde_json::from_str(old).unwrap();
    assert_eq!(members.iter().map(|m| (m.word.as_str(), m.register.as_str(), m.role.as_str())).collect::<Vec<_>>(), [("cease", "正式", ""), ("stop", "", "")]);
    // 库里的旧组改条目语体时照常重写
    let conn = db();
    let mut req = request("b1");
    req.items = vec![item("cease", &[])];
    req.groups = vec![group("近义", &["cease", "stop"])];
    ingest(&conn, req, "t").unwrap();
    conn.execute("UPDATE word_group SET members = ?1", [old]).unwrap();
    let id = list(&conn, None).unwrap().items[0].id.clone();
    update_item(&conn, NoteItemPatch { id, register: Some("中性".into()), ..Default::default() }, "t2").unwrap();
    assert!(list(&conn, None).unwrap().groups[0].members.contains(r#""register":"中性","role":"""#));
  }

  #[test]
  fn page_names_are_validated() {
    assert!(safe_page_name("abc-1_2.jpg").is_ok());
    assert!(safe_page_name("../x.jpg").is_err());
    assert!(safe_page_name("x.png").is_err());
  }

  #[test]
  fn tables_do_not_enter_review() {
    let conn = db();
    let mut req = request("b1");
    req.groups.clear();
    req.items = vec![{ let mut t = item("常见形状表达", &[]); t.kind = "table".into(); t.example = "circle round".into(); t }];
    let r = ingest(&conn, req, "t").unwrap();
    assert_eq!((r.tables_added, r.words_added), (1, 0));
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM review_word"), 0);
  }
}
