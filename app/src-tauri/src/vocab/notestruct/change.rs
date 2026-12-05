//! 124 和 AI 核对笔记：用户确认过的一条改动 → 写库，并记下改之前的样子（快照），可以「撤销这一条」。
//!
//! - 只改 note_item / word_group / review_word 这三张本来就同步的表；删除一律软删除。
//! - 快照做法：同一个事务里，改之前、改之后各读一遍这三张表，只记下有变化的行和列。
//!   这样不管改动顺带牵动了什么（比如组里去掉成员、复习词跟着改名），撤销都能一起还原。
//! - 撤销前先核对：要还原的列现在还是不是改完的样子；后来又被改过就拒绝，免得把后面的改动冲掉。

use rusqlite::{params, params_from_iter, types::Value as SqlValue, types::ValueRef, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use super::{
  clean_tag, ingest_in, normalize_word, now_text, one_line, open_db, valid_json_array, GroupMember, NoteIngestRequest,
  NoteIngestResult, GROUP_KINDS, ROLES,
};

const TABLES: [&str; 3] = ["note_item", "word_group", "review_word"];

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum NoteChange {
  #[serde(rename_all = "camelCase")]
  GroupKind { group_id: String, kind: String },
  #[serde(rename_all = "camelCase")]
  GroupRole { group_id: String, word: String, role: String },
  #[serde(rename_all = "camelCase")]
  GroupAdd { group_id: String, members: Vec<GroupMember> },
  #[serde(rename_all = "camelCase")]
  GroupRemove { group_id: String, words: Vec<String> },
  /// 把 words 从原组里拿出来另成一组
  #[serde(rename_all = "camelCase")]
  GroupSplit { group_id: String, words: Vec<String>, kind: String },
  /// 并进第一个组；kind 为空就沿用第一个组的类型
  #[serde(rename_all = "camelCase")]
  GroupMerge { group_ids: Vec<String>, #[serde(default)] kind: String },
  /// 改一条笔记的文字；没给的字段不动。规矩、改错的文字也走这里（word / gloss_en / gloss_zh）。
  #[serde(rename_all = "camelCase")]
  ItemEdit {
    item_id: String,
    #[serde(default)] word: Option<String>,
    #[serde(default)] pos: Option<String>,
    #[serde(default)] gloss_zh: Option<String>,
    #[serde(default)] gloss_en: Option<String>,
    #[serde(default)] senses: Option<String>,
    #[serde(default)] example: Option<String>,
    #[serde(default)] tags: Option<Vec<String>>,
  },
  /// 几条规矩并成一条：第一条换成 text，其余软删除
  #[serde(rename_all = "camelCase")]
  RuleMerge { item_ids: Vec<String>, text: String },
  #[serde(rename_all = "camelCase")]
  ItemDelete { item_id: String },
  /// 「需要你看一下」里的一条按 AI 的理解入库
  Ingest { request: NoteIngestRequest },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RowChange {
  pub table: String,
  pub id: String,
  /// 这一行是这次改动新建的（撤销 = 软删除）
  pub inserted: bool,
  /// 改之前（只含变化的列；新建行为空）
  pub before: Map<String, Value>,
  /// 改之后（变化的列；新建行是整行）
  pub after: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ChangeSnapshot {
  pub rows: Vec<RowChange>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteChangeResult {
  pub snapshot: ChangeSnapshot,
  /// 只有 ingest 有
  pub ingest: Option<NoteIngestResult>,
}

type Rows = BTreeMap<String, Map<String, Value>>;

fn to_json(value: ValueRef) -> Value {
  match value {
    ValueRef::Null | ValueRef::Blob(_) => Value::Null,
    ValueRef::Integer(n) => Value::from(n),
    ValueRef::Real(n) => Value::from(n),
    ValueRef::Text(text) => Value::from(String::from_utf8_lossy(text).into_owned()),
  }
}

fn to_sql(value: &Value) -> Result<SqlValue, String> {
  Ok(match value {
    Value::Null => SqlValue::Null,
    Value::Number(n) => match n.as_i64() {
      Some(i) => SqlValue::Integer(i),
      None => SqlValue::Real(n.as_f64().ok_or("撤销记录里的数字不对")?),
    },
    Value::String(s) => SqlValue::Text(s.clone()),
    _ => return Err("撤销记录里的内容不对".into()),
  })
}

fn read_rows(conn: &Connection, table: &str, id: Option<&str>) -> Result<Rows, String> {
  let sql = format!("SELECT * FROM {table} WHERE ?1 IS NULL OR id = ?1");
  let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
  let columns: Vec<String> = stmt.column_names().iter().map(|c| c.to_string()).collect();
  let mut rows = stmt.query(params![id]).map_err(|e| e.to_string())?;
  let mut out = Rows::new();
  while let Some(row) = rows.next().map_err(|e| e.to_string())? {
    let mut map = Map::new();
    for (index, column) in columns.iter().enumerate() {
      map.insert(column.clone(), to_json(row.get_ref(index).map_err(|e| e.to_string())?));
    }
    let key = map.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    out.insert(key, map);
  }
  Ok(out)
}

fn diff(table: &str, before: &Rows, after: Rows) -> Vec<RowChange> {
  let mut out = Vec::new();
  for (id, now) in after {
    match before.get(&id) {
      None => out.push(RowChange { table: table.into(), id, inserted: true, before: Map::new(), after: now }),
      Some(old) => {
        let changed: Vec<&String> = now.keys().filter(|key| *key != "updated_at" && old.get(*key) != now.get(*key)).collect();
        if changed.is_empty() { continue; }
        let pick = |map: &Map<String, Value>| changed.iter().map(|k| ((*k).clone(), map.get(*k).cloned().unwrap_or(Value::Null))).collect::<Map<_, _>>();
        out.push(RowChange { table: table.into(), id, inserted: false, before: pick(old), after: pick(&now) });
      }
    }
  }
  out
}

pub fn apply(conn: &Connection, change: NoteChange, now: &str) -> Result<NoteChangeResult, String> {
  let tx = conn.unchecked_transaction().map_err(|e| format!("开启事务失败：{e}"))?;
  let before: Vec<Rows> = TABLES.iter().map(|table| read_rows(&tx, table, None)).collect::<Result<_, _>>()?;
  let ingest = run(&tx, change, now)?;
  let mut snapshot = ChangeSnapshot::default();
  for (table, old) in TABLES.iter().zip(&before) {
    snapshot.rows.extend(diff(table, old, read_rows(&tx, table, None)?));
  }
  tx.commit().map_err(|e| format!("提交失败：{e}"))?;
  Ok(NoteChangeResult { snapshot, ingest })
}

pub fn revert(conn: &Connection, snapshot: &ChangeSnapshot, now: &str) -> Result<(), String> {
  const CHANGED_LATER: &str = "这一处后来又被改过，撤销不了。如果是后面确认的另一条改动改的，请先撤销那一条。";
  let tx = conn.unchecked_transaction().map_err(|e| format!("开启事务失败：{e}"))?;
  for row in &snapshot.rows {
    let table = TABLES.iter().find(|t| **t == row.table).ok_or("撤销记录里的表不对")?;
    let current = read_rows(&tx, table, Some(&row.id))?.remove(&row.id).ok_or("要撤销的内容找不到了")?;
    // 列名要拼进 SQL：只认这张表里真有的列。
    if row.before.keys().chain(row.after.keys()).any(|key| !current.contains_key(key)) { return Err("撤销记录里的字段不对".into()); }
    if row.inserted && current.get("deleted") == Some(&Value::from(1)) { continue; }
    if row.after.iter().any(|(key, value)| key != "updated_at" && current.get(key) != Some(value)) { return Err(CHANGED_LATER.into()); }
    if row.inserted {
      tx.execute(&format!("UPDATE {table} SET deleted = 1, updated_at = ?2 WHERE id = ?1"), params![row.id, now])
        .map_err(|e| format!("撤销失败：{e}"))?;
      continue;
    }
    let columns: Vec<&String> = row.before.keys().filter(|key| *key != "updated_at" && *key != "id").collect();
    let sets: String = columns.iter().map(|c| format!("{c} = ?, ")).collect();
    let mut values: Vec<SqlValue> = columns.iter().map(|c| to_sql(&row.before[*c])).collect::<Result<_, _>>()?;
    values.push(SqlValue::Text(now.to_string()));
    values.push(SqlValue::Text(row.id.clone()));
    tx.execute(&format!("UPDATE {table} SET {sets}updated_at = ? WHERE id = ?"), params_from_iter(values))
      .map_err(|e| format!("撤销失败：{e}"))?;
  }
  tx.commit().map_err(|e| format!("提交失败：{e}"))
}

struct Group {
  kind: String,
  members: Vec<GroupMember>,
  diff_note: String,
  source_label: String,
  batch_id: String,
}

fn load_group(conn: &Connection, id: &str) -> Result<Group, String> {
  let (kind, members, diff_note, source_label, batch_id): (String, String, String, String, String) = conn.query_row(
    "SELECT kind, members, diff_note, source_label, batch_id FROM word_group WHERE id = ?1 AND deleted = 0", [id],
    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
  ).map_err(|_| "找不到这个关系组（可能已经改掉或撤回了）".to_string())?;
  let members = serde_json::from_str(&members).map_err(|e| format!("读取关系组成员失败：{e}"))?;
  Ok(Group { kind, members, diff_note, source_label, batch_id })
}

fn check_kind(kind: &str) -> Result<(), String> {
  if GROUP_KINDS.contains(&kind) { Ok(()) } else { Err(format!("不支持的关系类型：{kind}")) }
}

/// 分工只在近义组里有意义。
fn fit_roles(kind: &str, members: &mut [GroupMember]) {
  if kind != "近义" { members.iter_mut().for_each(|m| m.role.clear()); }
}

/// 写回一个组；成员不到 2 个就软删除。
fn store_group(conn: &Connection, id: &str, kind: &str, members: &[GroupMember], now: &str) -> Result<(), String> {
  let json = serde_json::to_string(members).map_err(|e| e.to_string())?;
  conn.execute("UPDATE word_group SET kind = ?2, members = ?3, deleted = ?4, updated_at = ?5 WHERE id = ?1",
    params![id, kind, json, (members.len() < 2) as i64, now]).map_err(|e| format!("保存关系组失败：{e}"))?;
  Ok(())
}

fn key_of(member: &GroupMember) -> String { normalize_word(&member.word) }

/// words 必须都在组里；返回它们的 key。
fn keys_in(group: &Group, words: &[String]) -> Result<BTreeSet<String>, String> {
  let present: BTreeSet<String> = group.members.iter().map(key_of).collect();
  let keys: BTreeSet<String> = words.iter().map(|w| normalize_word(w)).filter(|w| !w.is_empty()).collect();
  if keys.is_empty() { return Err("没有指明是哪个词".into()); }
  if let Some(missing) = keys.iter().find(|k| !present.contains(*k)) { return Err(format!("组里没有「{missing}」")); }
  Ok(keys)
}

fn run(conn: &Connection, change: NoteChange, now: &str) -> Result<Option<NoteIngestResult>, String> {
  match change {
    NoteChange::GroupKind { group_id, kind } => {
      check_kind(&kind)?;
      let mut group = load_group(conn, &group_id)?;
      if group.kind == kind { return Err(format!("这一组本来就是{kind}")); }
      fit_roles(&kind, &mut group.members);
      store_group(conn, &group_id, &kind, &group.members, now)?;
    }
    NoteChange::GroupRole { group_id, word, role } => {
      if !ROLES.contains(&role.as_str()) { return Err(format!("不支持的分工：{role}")); }
      let mut group = load_group(conn, &group_id)?;
      if group.kind != "近义" { return Err("只有近义组才分升级词和原说法".into()); }
      let keys = keys_in(&group, &[word])?;
      group.members.iter_mut().filter(|m| keys.contains(&key_of(m))).for_each(|m| m.role = role.clone());
      store_group(conn, &group_id, &group.kind, &group.members, now)?;
    }
    NoteChange::GroupAdd { group_id, members } => {
      let mut group = load_group(conn, &group_id)?;
      let mut keys: BTreeSet<String> = group.members.iter().map(key_of).collect();
      let mut added = 0;
      for member in members {
        let word = member.word.trim().to_string();
        let key = normalize_word(&word);
        if word.is_empty() || !keys.insert(key.clone()) { continue; }
        if word.chars().count() > 200 { return Err("词不能超过 200 个字符".into()); }
        if !ROLES.contains(&member.role.as_str()) { return Err(format!("不支持的分工：{}", member.role)); }
        group.members.push(GroupMember { word, word_key: key, register: String::new(), role: member.role });
        added += 1;
      }
      if added == 0 { return Err("要加的词组里已经有了".into()); }
      fit_roles(&group.kind, &mut group.members);
      store_group(conn, &group_id, &group.kind, &group.members, now)?;
    }
    NoteChange::GroupRemove { group_id, words } => {
      let mut group = load_group(conn, &group_id)?;
      let keys = keys_in(&group, &words)?;
      group.members.retain(|m| !keys.contains(&key_of(m)));
      store_group(conn, &group_id, &group.kind, &group.members, now)?;
    }
    NoteChange::GroupSplit { group_id, words, kind } => {
      check_kind(&kind)?;
      let group = load_group(conn, &group_id)?;
      let keys = keys_in(&group, &words)?;
      let (mut moved, rest): (Vec<_>, Vec<_>) = group.members.into_iter().partition(|m| keys.contains(&key_of(m)));
      if moved.len() < 2 { return Err("拆出来的新组至少要有两个词".into()); }
      if rest.is_empty() { return Err("整组的词都拆出来了，这应该是改组的类型".into()); }
      fit_roles(&kind, &mut moved);
      store_group(conn, &group_id, &group.kind, &rest, now)?;
      let json = serde_json::to_string(&moved).map_err(|e| e.to_string())?;
      conn.execute(
        "INSERT INTO word_group (id, kind, members, diff_note, source_label, batch_id, created_at, updated_at, deleted)
         VALUES (?1, ?2, ?3, '', ?4, ?5, ?6, ?6, 0)",
        params![format!("grp:{}", uuid::Uuid::new_v4()), kind, json, group.source_label, group.batch_id, now],
      ).map_err(|e| format!("新建关系组失败：{e}"))?;
    }
    NoteChange::GroupMerge { group_ids, kind } => {
      let ids: Vec<&String> = group_ids.iter().collect::<BTreeSet<_>>().into_iter().collect();
      if ids.len() < 2 { return Err("合并至少要两个不同的组".into()); }
      let first = &group_ids[0];
      let mut target = load_group(conn, first)?;
      let kind = if kind.is_empty() { target.kind.clone() } else { kind };
      check_kind(&kind)?;
      let mut keys: BTreeSet<String> = target.members.iter().map(key_of).collect();
      let mut labels: Vec<String> = target.source_label.split('；').filter(|s| !s.is_empty()).map(String::from).collect();
      let mut notes: Vec<String> = vec![target.diff_note.clone()];
      for id in ids.into_iter().filter(|id| *id != first) {
        let other = load_group(conn, id)?;
        for member in other.members {
          if keys.insert(key_of(&member)) { target.members.push(member); }
        }
        for label in other.source_label.split('；').filter(|s| !s.is_empty()) {
          if !labels.iter().any(|l| l == label) { labels.push(label.to_string()); }
        }
        notes.push(other.diff_note);
        conn.execute("UPDATE word_group SET deleted = 1, updated_at = ?2 WHERE id = ?1", params![id, now])
          .map_err(|e| format!("合并关系组失败：{e}"))?;
      }
      notes.retain(|n| !n.is_empty());
      notes.dedup();
      fit_roles(&kind, &mut target.members);
      store_group(conn, first, &kind, &target.members, now)?;
      conn.execute("UPDATE word_group SET diff_note = ?2, source_label = ?3 WHERE id = ?1", params![first, notes.join("；"), labels.join("；")])
        .map_err(|e| format!("合并关系组失败：{e}"))?;
    }
    NoteChange::ItemEdit { item_id, word, pos, gloss_zh, gloss_en, senses, example, tags } => {
      let item = load_item(conn, &item_id)?;
      let set = |column: &str, value: &str| -> Result<(), String> {
        conn.execute(&format!("UPDATE note_item SET {column} = ?2, updated_at = ?3 WHERE id = ?1"), params![item_id, value, now])
          .map(|_| ()).map_err(|e| format!("保存笔记失败：{e}"))
      };
      let limited = |value: &str, max: usize, what: &str| -> Result<String, String> {
        if value.chars().count() > max { return Err(format!("{what}太长（最多 {max} 字）")); }
        Ok(value.trim().to_string())
      };
      let long = matches!(item.kind.as_str(), "fix" | "rule" | "sentence");
      if let Some(value) = &pos { set("pos", &limited(value, 40, "词性")?)?; }
      if let Some(value) = &gloss_en {
        let value = limited(value, 600, "英文")?;
        if item.kind == "fix" && value.is_empty() { return Err("改错的「改成的」不能是空的".into()); }
        set("gloss_en", &value)?;
      }
      if let Some(value) = &example { set("example", &limited(value, 4000, "例句")?)?; }
      if let Some(value) = &senses {
        if !valid_json_array(value) { return Err("多义项不是 JSON 数组".into()); }
        set("senses", value)?;
        if value != "[]" { set("headword_only", "0")?; }
      }
      if let Some(list) = &tags {
        let list: Vec<String> = list.iter().map(|t| clean_tag(t)).filter(|t| !t.is_empty()).collect();
        set("tags", &serde_json::to_string(&list).map_err(|e| e.to_string())?)?;
      }
      if let Some(value) = &gloss_zh {
        let value = limited(value, 300, "中文")?;
        set("gloss_zh", &value)?;
        if !value.is_empty() { set("headword_only", "0")?; }
        // 复习词的备注原来就是抄的这条中文时，一起改。
        if !item.word_id.is_empty() {
          conn.execute("UPDATE review_word SET note = ?3, updated_at = ?4 WHERE id = ?1 AND deleted = 0 AND note = ?2",
            params![item.word_id, one_line(&item.gloss_zh), one_line(&value), now]).map_err(|e| format!("更新复习词失败：{e}"))?;
        }
      }
      if let Some(value) = &word {
        let value = limited(value, if long { 600 } else { 200 }, "词目")?;
        if value.is_empty() { return Err("词目不能为空".into()); }
        rename_item(conn, &item_id, &item, &value, now)?;
      }
    }
    NoteChange::RuleMerge { item_ids, text } => {
      let text = text.trim().to_string();
      if text.is_empty() || text.chars().count() > 600 { return Err("合并后的规矩不能为空，且不能超过 600 字".into()); }
      if item_ids.iter().collect::<BTreeSet<_>>().len() < 2 { return Err("合并至少要两条不同的规矩".into()); }
      for id in &item_ids {
        if load_item(conn, id)?.kind != "rule" { return Err("只有规矩能这样合并".into()); }
      }
      conn.execute("UPDATE note_item SET word = ?2, word_key = ?3, updated_at = ?4 WHERE id = ?1",
        params![item_ids[0], text, normalize_word(&text), now]).map_err(|e| format!("保存规矩失败：{e}"))?;
      for id in item_ids.iter().skip(1).filter(|id| **id != item_ids[0]) {
        conn.execute("UPDATE note_item SET deleted = 1, updated_at = ?2 WHERE id = ?1", params![id, now])
          .map_err(|e| format!("删除规矩失败：{e}"))?;
      }
    }
    NoteChange::ItemDelete { item_id } => {
      let item = load_item(conn, &item_id)?;
      conn.execute("UPDATE note_item SET deleted = 1, updated_at = ?2 WHERE id = ?1", params![item_id, now])
        .map_err(|e| format!("删除笔记失败：{e}"))?;
      if item.kind == "word" {
        // 这条笔记带进来的复习词，没有别的笔记还指着它时一起删掉。
        if !item.word_id.is_empty() {
          conn.execute(
            "UPDATE review_word SET deleted = 1, updated_at = ?2 WHERE id = ?1 AND deleted = 0
               AND NOT EXISTS(SELECT 1 FROM note_item WHERE word_id = ?1 AND deleted = 0)",
            params![item.word_id, now]).map_err(|e| format!("删除复习词失败：{e}"))?;
        }
        // 这个词没有别的笔记条目了：从关系组里去掉。
        if !has_word_item(conn, &item.word_key)? {
          for (id, kind, mut members) in groups_with(conn, &item.word_key)? {
            members.retain(|m| key_of(m) != item.word_key);
            store_group(conn, &id, &kind, &members, now)?;
          }
        }
      }
    }
    NoteChange::Ingest { request } => return Ok(Some(ingest_in(conn, request, now)?)),
  }
  Ok(None)
}

struct Item {
  kind: String,
  word_key: String,
  gloss_zh: String,
  word_id: String,
}

fn load_item(conn: &Connection, id: &str) -> Result<Item, String> {
  conn.query_row("SELECT kind, word_key, gloss_zh, word_id FROM note_item WHERE id = ?1 AND deleted = 0", [id],
    |r| Ok(Item { kind: r.get(0)?, word_key: r.get(1)?, gloss_zh: r.get(2)?, word_id: r.get(3)? }))
    .map_err(|_| "找不到这条笔记（可能已经删掉或撤回了）".to_string())
}

fn has_word_item(conn: &Connection, key: &str) -> Result<bool, String> {
  conn.query_row("SELECT EXISTS(SELECT 1 FROM note_item WHERE kind = 'word' AND word_key = ?1 AND deleted = 0)", [key], |r| r.get(0))
    .map_err(|e| e.to_string())
}

fn groups_with(conn: &Connection, key: &str) -> Result<Vec<(String, String, Vec<GroupMember>)>, String> {
  let mut stmt = conn.prepare("SELECT id, kind, members FROM word_group WHERE deleted = 0").map_err(|e| e.to_string())?;
  let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
    .map_err(|e| e.to_string())?.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?;
  Ok(rows.into_iter().filter_map(|(id, kind, text)| {
    let members: Vec<GroupMember> = serde_json::from_str(&text).ok()?;
    members.iter().any(|m| key_of(m) == key).then_some((id, kind, members))
  }).collect())
}

/// 改词目：条目、关系组里的同一个词、它带进来的复习词一起改。
fn rename_item(conn: &Connection, item_id: &str, item: &Item, word: &str, now: &str) -> Result<(), String> {
  let key = normalize_word(word);
  conn.execute("UPDATE note_item SET word = ?2, word_key = ?3, updated_at = ?4 WHERE id = ?1", params![item_id, word, key, now])
    .map_err(|e| format!("保存笔记失败：{e}"))?;
  if item.kind != "word" { return Ok(()); }
  if !has_word_item(conn, &item.word_key)? || item.word_key == key {
    for (id, kind, mut members) in groups_with(conn, &item.word_key)? {
      for member in members.iter_mut().filter(|m| key_of(m) == item.word_key) {
        member.word = word.to_string();
        member.word_key = key.clone();
      }
      let mut seen = BTreeSet::new();
      members.retain(|m| seen.insert(key_of(m)));
      store_group(conn, &id, &kind, &members, now)?;
    }
  }
  if item.word_id.is_empty() { return Ok(()); }
  let taken: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM review_word WHERE word_norm = ?1 AND deleted = 0 AND id != ?2)",
    params![key, item.word_id], |r| r.get(0)).map_err(|e| e.to_string())?;
  if taken {
    // 改对之后词库里本来就有这个词：认错的那个复习词删掉，不留两个一样的。
    conn.execute("UPDATE review_word SET deleted = 1, updated_at = ?2 WHERE id = ?1 AND deleted = 0", params![item.word_id, now])
      .map_err(|e| format!("删除复习词失败：{e}"))?;
    conn.execute("UPDATE note_item SET word_id = '' WHERE id = ?1", [item_id]).map_err(|e| format!("保存笔记失败：{e}"))?;
  } else {
    let raw: Option<String> = conn.query_row("SELECT raw FROM review_word WHERE id = ?1", [&item.word_id], |r| r.get(0)).ok();
    if let Some(raw) = raw {
      let mut cells: Vec<String> = raw.split('|').map(String::from).collect();
      if cells.len() > 2 { cells[1] = format!(" {} ", one_line(word)); }
      conn.execute("UPDATE review_word SET word = ?2, word_norm = ?3, raw = ?4, updated_at = ?5 WHERE id = ?1 AND deleted = 0",
        params![item.word_id, one_line(word), key, cells.join("|"), now]).map_err(|e| format!("更新复习词失败：{e}"))?;
    }
  }
  Ok(())
}

pub fn apply_at(path: &Path, change: NoteChange) -> Result<NoteChangeResult, String> {
  apply(&open_db(path)?, change, &now_text())
}

pub fn revert_at(path: &Path, snapshot: &ChangeSnapshot) -> Result<(), String> {
  revert(&open_db(path)?, snapshot, &now_text())
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::vocab::schema;
  use serde_json::json;

  fn db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    schema::migrate(&conn).unwrap();
    let item = |kind: &str, word: &str, en: &str| json!({"kind": kind, "word": word, "glossZh": "中文", "glossEn": en, "tags": ["好东西"], "sourceLabel": "a.pdf 第 2 页"});
    let member = |w: &str, role: &str| json!({"word": w, "role": role});
    let request: NoteIngestRequest = serde_json::from_value(json!({
      "batchId": "b1", "date": "2026-12-04",
      "items": [item("word", "residence", ""), item("word", "cease", ""), item("rule", "Put clarity first", ""), item("rule", "Clarity matters most", ""), item("fix", "speaking of", "regarding")],
      "groups": [
        {"kind": "近义", "members": [member("residence", "升级词"), member("resident", "原说法")]},
        {"kind": "近义", "members": [member("cease", "升级词"), member("stop", "原说法"), member("end", "原说法"), member("halt", "")], "diffNote": "甲"},
        {"kind": "易混", "members": [member("bulky", ""), member("chunky", "")], "diffNote": "乙", "sourceLabel": "b.pdf"}
      ]
    })).unwrap();
    ingest_in(&conn, request, "t0").unwrap();
    conn
  }

  /// 三张表去掉 updated_at、只看没删的行：撤销后应当和改之前一模一样。
  fn state(conn: &Connection) -> Vec<Rows> {
    TABLES.iter().map(|table| {
      let mut rows = read_rows(conn, table, None).unwrap();
      rows.retain(|_, row| row["deleted"] == Value::from(0));
      rows.values_mut().for_each(|row| { row.remove("updated_at"); });
      rows
    }).collect()
  }

  fn item_id(conn: &Connection, word: &str) -> String {
    conn.query_row("SELECT id FROM note_item WHERE word = ?1", [word], |r| r.get(0)).unwrap()
  }
  fn group_id(conn: &Connection, word: &str) -> String { groups_with(conn, word).unwrap()[0].0.clone() }
  fn group_of(conn: &Connection, word: &str) -> Vec<(String, Vec<(String, String)>)> {
    groups_with(conn, word).unwrap().into_iter().map(|(_, kind, m)| (kind, m.into_iter().map(|m| (m.word, m.role)).collect())).collect()
  }
  fn text(conn: &Connection, sql: &str, p: &str) -> String { conn.query_row(sql, [p], |r| r.get(0)).unwrap() }
  fn count(conn: &Connection, sql: &str) -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() }

  /// 做一条改动（用前端发来的 JSON 形状）→ 检查 → 撤销 → 和原来一样。
  fn round_trip(conn: &Connection, change: Value, check: impl Fn(&Connection)) {
    let before = state(conn);
    let change: NoteChange = serde_json::from_value(change).unwrap();
    let result = apply(conn, change, "t1").unwrap();
    check(conn);
    assert!(!result.snapshot.rows.is_empty());
    // 快照经过前端存盘再传回来
    let snapshot: ChangeSnapshot = serde_json::from_str(&serde_json::to_string(&result.snapshot).unwrap()).unwrap();
    revert(conn, &snapshot, "t2").unwrap();
    assert_eq!(state(conn), before);
  }

  #[test]
  fn change_group_kind_role_add_remove() {
    let conn = db();
    let id = group_id(&conn, "residence");
    round_trip(&conn, json!({"op": "group_kind", "groupId": id, "kind": "词族"}), |c| {
      assert_eq!(group_of(c, "residence"), [("词族".to_string(), vec![("residence".into(), "".into()), ("resident".into(), "".into())])]);
    });
    round_trip(&conn, json!({"op": "group_role", "groupId": id, "word": "Resident", "role": "升级词"}), |c| {
      assert_eq!(group_of(c, "residence")[0].1[1].1, "升级词");
    });
    round_trip(&conn, json!({"op": "group_add", "groupId": id, "members": [{"word": "dwelling", "role": "原说法"}]}), |c| {
      assert_eq!(group_of(c, "dwelling")[0].1.len(), 3);
    });
    let cease = group_id(&conn, "cease");
    round_trip(&conn, json!({"op": "group_remove", "groupId": cease, "words": ["halt"]}), |c| assert!(group_of(c, "halt").is_empty()));
    // 只剩一个词：组删掉，撤销后回来
    round_trip(&conn, json!({"op": "group_remove", "groupId": id, "words": ["resident"]}), |c| assert!(group_of(c, "residence").is_empty()));
    for bad in [
      json!({"op": "group_kind", "groupId": id, "kind": "乱写"}),
      json!({"op": "group_kind", "groupId": "没有", "kind": "词族"}),
      json!({"op": "group_role", "groupId": id, "word": "nobody", "role": "升级词"}),
      json!({"op": "group_add", "groupId": id, "members": [{"word": "resident"}]}),
    ] {
      assert!(apply(&conn, serde_json::from_value(bad).unwrap(), "t").is_err());
    }
  }

  #[test]
  fn change_group_split_and_merge() {
    let conn = db();
    let cease = group_id(&conn, "cease");
    round_trip(&conn, json!({"op": "group_split", "groupId": cease, "words": ["end", "halt"], "kind": "同形"}), |c| {
      assert_eq!(group_of(c, "cease")[0].1.len(), 2);
      assert_eq!(group_of(c, "end"), [("同形".to_string(), vec![("end".into(), "".into()), ("halt".into(), "".into())])]);
    });
    assert!(apply(&conn, serde_json::from_value(json!({"op": "group_split", "groupId": cease, "words": ["end"], "kind": "同形"})).unwrap(), "t").is_err());
    let bulky = group_id(&conn, "bulky");
    round_trip(&conn, json!({"op": "group_merge", "groupIds": [cease, bulky]}), |c| {
      assert_eq!(group_of(c, "bulky")[0].1.len(), 6);
      assert_eq!(count(c, "SELECT COUNT(*) FROM word_group WHERE deleted = 0"), 2);
      assert_eq!(text(c, "SELECT diff_note FROM word_group WHERE id = ?1", &cease), "甲；乙");
    });
    assert!(apply(&conn, serde_json::from_value(json!({"op": "group_merge", "groupIds": [cease, cease]})).unwrap(), "t").is_err());
  }

  #[test]
  fn change_item_text_and_rename() {
    let conn = db();
    let id = item_id(&conn, "residence");
    round_trip(&conn, json!({"op": "item_edit", "itemId": id, "glossZh": "住所", "senses": "[{\"gloss_zh\":\"住所\"}]", "example": "His residence.", "tags": ["#新"], "pos": "n"}), |c| {
      assert_eq!(text(c, "SELECT gloss_zh || example || tags || pos FROM note_item WHERE id = ?1", &id), "住所His residence.[\"新\"]n");
      assert_eq!(text(c, "SELECT note FROM review_word WHERE word_norm = ?1", "residence"), "住所");
    });
    round_trip(&conn, json!({"op": "item_edit", "itemId": id, "word": "residency"}), |c| {
      assert_eq!(group_of(c, "residency")[0].1[0].0, "residency");
      assert!(text(c, "SELECT raw FROM review_word WHERE word_norm = ?1", "residency").starts_with("| residency |"));
    });
    // 改成词库里已有的词：不留两个复习词
    round_trip(&conn, json!({"op": "item_edit", "itemId": id, "word": "cease"}), |c| {
      assert_eq!(count(c, "SELECT COUNT(*) FROM review_word WHERE word_norm = 'cease' AND deleted = 0"), 1);
      assert_eq!(count(c, "SELECT COUNT(*) FROM review_word WHERE word_norm = 'residence' AND deleted = 0"), 0);
    });
    let fix = item_id(&conn, "speaking of");
    round_trip(&conn, json!({"op": "item_edit", "itemId": fix, "word": "speaking about", "glossEn": "as for", "glossZh": "更正式"}), |c| {
      assert_eq!(text(c, "SELECT word || '>' || gloss_en FROM note_item WHERE id = ?1", &fix), "speaking about>as for");
    });
    assert!(apply(&conn, serde_json::from_value(json!({"op": "item_edit", "itemId": fix, "glossEn": " "})).unwrap(), "t").is_err());
  }

  #[test]
  fn change_rule_merge_and_delete() {
    let conn = db();
    let (a, b) = (item_id(&conn, "Put clarity first"), item_id(&conn, "Clarity matters most"));
    round_trip(&conn, json!({"op": "rule_merge", "itemIds": [a, b], "text": "Clarity first"}), |c| {
      assert_eq!(count(c, "SELECT COUNT(*) FROM note_item WHERE kind = 'rule' AND deleted = 0"), 1);
      assert_eq!(text(c, "SELECT word FROM note_item WHERE id = ?1", &a), "Clarity first");
    });
    let id = item_id(&conn, "residence");
    round_trip(&conn, json!({"op": "item_delete", "itemId": id}), |c| {
      assert_eq!(count(c, "SELECT COUNT(*) FROM note_item WHERE word_key = 'residence' AND deleted = 0"), 0);
      assert_eq!(count(c, "SELECT COUNT(*) FROM review_word WHERE word_norm = 'residence' AND deleted = 0"), 0);
      assert!(group_of(c, "resident").is_empty());
    });
    let word = item_id(&conn, "residence");
    assert!(apply(&conn, serde_json::from_value(json!({"op": "rule_merge", "itemIds": [a, word], "text": "x"})).unwrap(), "t").is_err());
  }

  #[test]
  fn change_ingest_review_entry_can_be_reverted() {
    let conn = db();
    let request = json!({"batchId": "b1", "date": "2026-12-04",
      "items": [{"kind": "word", "word": "intuitive", "glossZh": "直觉的"}],
      "groups": [{"kind": "近义", "members": [{"word": "intuitive", "role": "升级词"}, {"word": "instinctive", "role": "原说法"}]}]});
    round_trip(&conn, json!({"op": "ingest", "request": request}), |c| {
      assert_eq!(count(c, "SELECT COUNT(*) FROM note_item WHERE word_key = 'intuitive' AND deleted = 0"), 1);
      assert_eq!(count(c, "SELECT COUNT(*) FROM review_word WHERE word_norm = 'intuitive' AND deleted = 0"), 1);
    });
  }

  #[test]
  fn revert_refuses_when_changed_again_and_failed_change_writes_nothing() {
    let conn = db();
    let id = group_id(&conn, "residence");
    let apply_json = |value: Value| apply(&conn, serde_json::from_value(value).unwrap(), "t");
    let first = apply_json(json!({"op": "group_add", "groupId": id, "members": [{"word": "abode"}]})).unwrap();
    let second = apply_json(json!({"op": "group_kind", "groupId": id, "kind": "词族"})).unwrap();
    assert!(revert(&conn, &first.snapshot, "t").unwrap_err().contains("又被改过"));
    assert_eq!(group_of(&conn, "abode")[0].0, "词族");
    revert(&conn, &second.snapshot, "t").unwrap();
    revert(&conn, &first.snapshot, "t").unwrap();
    assert!(group_of(&conn, "abode").is_empty());
    // 改到一半出错：整条回滚
    let before = state(&conn);
    assert!(apply_json(json!({"op": "item_edit", "itemId": item_id(&conn, "residence"), "example": "x", "senses": "坏的"})).is_err());
    assert_eq!(state(&conn), before);
    // 乱造的撤销记录不能写进别的表或别的列
    let mut forged = second.snapshot.clone();
    forged.rows[0].table = "sqlite_master".into();
    assert!(revert(&conn, &forged, "t").is_err());
  }
}
