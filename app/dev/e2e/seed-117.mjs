// 117 两个真实窗口脚本共用的夹具：带标签、近义组、易混组、课件表格、只有词头的笔记库，外加两条随手记。
// 应用要先启动过一次（库已建好）且已经停掉。
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function seed117(session) {
  const db = new DatabaseSync(path.join(session.appData, 'vocab.db'));
  const at = '2026-12-03T00:00:00Z';
  const later = '2026-12-04T00:00:00Z';
  try {
    db.exec('BEGIN IMMEDIATE');
    const word = db.prepare(`INSERT INTO review_word (id, ord, line, raw, word, word_norm, issue, added_at, status, level, due, note, imported_at, updated_at, deleted, source, verification_status)
      VALUES (?, ?, 1, ?, ?, ?, '笔记', '2026-12-03', ?, ?, ?, '', ?, ?, 0, '笔记 12.3 第 2 页', '未查证')`);
    const item = db.prepare(`INSERT INTO note_item (id, kind, word_key, word, gloss_zh, register, example, tags, headword_only, source_label, batch_id, word_id, created_at, updated_at, deleted)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '12.3.pdf 第 2 页', ?, ?, ?, ?, 0)`);
    const words = [
      ['cease', '停止', '正式', ['好东西', '同义替换'], 'b1', at, 0],
      ['augment', '增加，扩大', '正式', ['同义替换'], 'b1', at, 0],
      ['bulky', '体积大的、笨重的', '中性', ['好东西'], 'b1', at, 0],
      ['chunky', '厚实的、矮胖的', '', ['同形'], 'b1', at, 0],
      ['hinder', '阻碍', '正式', ['期末语料收集'], 'b1', at, 0],
      ['fulfil', '', '', ['期末语料收集'], 'b2', later, 1],
    ];
    words.forEach(([name, zh, register, tags, batch, time, head], i) => {
      // cease 到期，让「词库」上有到期角标。
      word.run(`rv:117-${name}`, i + 1, `| ${name} |`, name, name, i === 0 ? 'L1' : '🧊冷库', i === 0 ? 1 : null, i === 0 ? '2026-01-01' : '', time, time);
      item.run(`note:117-${name}`, 'word', name, name, zh, register, '', JSON.stringify(tags), head, batch, `rv:117-${name}`, time, time);
    });
    item.run('note:117-table', 'table', 'affect-effect', '课件表格：affect 和 effect', '', '', 'affect | 动词 | 影响\neffect | 名词 | 效果', JSON.stringify(['好东西']), 0, 'b2', '', later, later);
    const group = db.prepare(`INSERT INTO word_group (id, kind, members, diff_note, source_label, batch_id, created_at, updated_at, deleted) VALUES (?, ?, ?, '', '12.3.pdf 第 2 页', 'b1', ?, ?, 0)`);
    const members = list => JSON.stringify(list.map(([w, r = '', role]) => ({ word: w, word_key: w, register: r, ...(role ? { role } : {}) })));
    // cease 组带 role（新数据）；augment 组没有（旧数据）
    group.run('grp:near-cease', '近义', members([['cease', '正式', '升级词'], ['stop', '口语', '原说法'], ['end', '中性', '原说法']]), at, at);
    group.run('grp:near-augment', '近义', members([['augment', '正式'], ['improve', '中性']]), at, at);
    group.run('grp:mix-bulky', '易混', members([['bulky'], ['chunky']]), at, at);
    group.run('grp:mix-cease', '易混', members([['cease'], ['hinder']]), at, at);
    const quick = db.prepare("INSERT INTO quick_note (body, created_at, updated_at, device_id) VALUES (?, ?, ?, 'e2e-117')");
    quick.run('117 随手记一', at, at);
    quick.run('117 随手记二', at, at);
    db.exec('COMMIT');
  } finally { db.close(); }
}
