import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readTextFile } from '@tauri-apps/plugin-fs';
import type { PickRow } from './dailyWords';
import type { DefinitionImportReport, DefinitionImportRequest, BrowseData, CoachArchiveData, CoachArchivePlan, CoachArchiveRequest, ErrorArchiveImportInput, ErrorImportReport, ImportPreviewReport, ImportReport, InboxConfirmRequest, InboxConfirmResult, ManualAddRequest, ManualAddResult, ExampleAddRequest, ExampleScene, SceneSetRequest, QuickNote, QuickNoteAddRequest, QuickNoteStatus, FlaggedSurface, NoteAddRequest, NoteUpdateRequest, ReviewEventRequest, ReviewEventResult, ReviewMetadataRequest, ReviewMetadataResult, ReviewSubmitRequest, ReviewSubmitResult, SourceSnapshot, VocabExportResult, VocabImportInput, VocabExample, VocabNote, VocabStats, VocabDefinitionEn, DefinitionEnAddRequest, DefinitionEnUpdateRequest } from './types';
import { exportFileName, type ExportKind } from './export';
import type { ChangeResult, ChangeSnapshot, NoteChangeOp } from './noteCheck';
import type { GroupMember, NoteGroupKind, NoteIngestRequest, NoteIngestResult, NoteListResult, NoteRegister, NoteUndoResult } from './noteStruct';
import type { NoteHabit } from './noteHabits';
import { notifyQuickNotesChanged } from '../quicknote/changed';
import { requestSync } from '../sync/manager';

// 072：写入类操作成功后请求一次自动同步（没开同步时什么也不做）。
const thenSync = <T,>(p: Promise<T>): Promise<T> => p.then(r => { requestSync(); return r; });

/** 115 笔记结构：字节 ↔ base64（原图只存本机，data URL 才能被 CSP 放行显示）。 */
const base64ToBytes = (base64: string): number[] => Array.from(Uint8Array.from(atob(base64), c => c.charCodeAt(0)));
const bytesToBase64 = (bytes: number[]): string => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.slice(i, i + 0x8000));
  return btoa(text);
};

export const noteStructApi = {
  ingest(request: NoteIngestRequest): Promise<NoteIngestResult> {
    return thenSync(invoke<NoteIngestResult>('note_struct_ingest', { request }));
  },
  undo(batchId: string): Promise<NoteUndoResult> {
    return thenSync(invoke<NoteUndoResult>('note_struct_undo', { batchId }));
  },
  list(batchId?: string): Promise<NoteListResult> {
    return invoke<NoteListResult>('note_struct_list', { batchId: batchId ?? null });
  },
  /** 125：习惯单独查询；list() 在 Rust 层就排除了 habit。 */
  habitList(): Promise<NoteHabit[]> {
    return invoke<NoteHabit[]>('note_habit_list');
  },
  habitSave(request: { id?: string; text: string }): Promise<NoteHabit> {
    return thenSync(invoke<NoteHabit>('note_habit_save', { request }));
  },
  habitDelete(id: string): Promise<void> {
    return thenSync(invoke<void>('note_habit_delete', { id }));
  },
  /** 116：就地改笔记条目（没给的字段不动）。 */
  updateItem(patch: { id: string; register?: NoteRegister; usageTip?: string; glossZh?: string; senses?: string; tags?: string[] }): Promise<void> {
    return thenSync(invoke<void>('note_item_update', { patch }));
  },
  /** 118：把冷库笔记词转成待考察，之后复用首考和复习流程。 */
  addToReview(noteItemId: string): Promise<void> {
    return thenSync(invoke<void>('note_item_add_to_review', { noteItemId }));
  },
  /** 116：写 AI 批量给的替换提醒和补充近义词（只填空着的）。 */
  applyTips(tips: { itemId: string; usageTip: string; extraSynonyms: string[] }[]): Promise<number> {
    return thenSync(invoke<number>('note_tips_apply', { tips }));
  },
  /** 116：改关系组成员；id 为空 = 新建；少于 2 个词时删掉这组。 */
  saveGroup(request: { id: string; kind: NoteGroupKind; members: GroupMember[] }): Promise<void> {
    return thenSync(invoke<void>('note_group_save', { request }));
  },
  saveDiff(request: { id: string; diffNote: string; onlyIfEmpty?: boolean }): Promise<void> {
    return thenSync(invoke<void>('note_group_diff', { request }));
  },
  /** 119：改说明书段落。AI 批量结果用 onlyIfEmpty，不覆盖手动改过的。返回实际改了几条。 */
  setSections(items: { itemId: string; section: string }[], onlyIfEmpty: boolean): Promise<number> {
    return thenSync(invoke<number>('note_section_set', { items, onlyIfEmpty }));
  },
  /** 124：用户确认过的一条改动；返回改之前的快照。 */
  applyChange(change: NoteChangeOp): Promise<ChangeResult> {
    return thenSync(invoke<ChangeResult>('note_change_apply', { change }));
  },
  /** 124：撤销一条改动。 */
  revertChange(snapshot: ChangeSnapshot): Promise<void> {
    return thenSync(invoke<void>('note_change_revert', { snapshot }));
  },
  /** 原图存本机（不同步）；name 形如 `xxxx.jpg`。 */
  pageSave(name: string, base64: string): Promise<void> {
    return invoke<void>('note_page_save', { request: { name, data: base64ToBytes(base64) } });
  },
  /** 本机没有这张图（别的设备录入的）返回 null。 */
  async pageLoad(name: string): Promise<string | null> {
    const bytes = await invoke<number[] | null>('note_page_load', { name });
    return bytes ? `data:image/jpeg;base64,${bytesToBase64(bytes)}` : null;
  },
};

export const vocabApi = {
  async pickMarkdown(): Promise<SourceSnapshot | null> {
    const selected = await open({
      multiple: false,
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
    });
    if (typeof selected !== 'string') return null;
    const content = await readTextFile(selected);
    const parts = selected.split(/[/\\]/);
    return { fileName: parts[parts.length - 1] || selected, content };
  },

  import(input: VocabImportInput): Promise<ImportReport> {
    return invoke<ImportReport>('vocab_import', { request: input });
  },

  previewImport(input: VocabImportInput): Promise<ImportPreviewReport> {
    return invoke<ImportPreviewReport>('vocab_import_preview', { request: input });
  },

  async pickMarkdowns(): Promise<SourceSnapshot[]> {
    const selected = await open({
      multiple: true,
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
    });
    if (!Array.isArray(selected)) return [];
    return Promise.all(selected.map(async path => {
      const content = await readTextFile(path);
      const parts = path.split(/[/\\]/);
      return { fileName: parts[parts.length - 1] || path, content };
    }));
  },

  previewDefinitions(request: DefinitionImportRequest): Promise<DefinitionImportReport> {
    return invoke<DefinitionImportReport>('vocab_definition_preview', { request });
  },

  importDefinitions(request: DefinitionImportRequest): Promise<DefinitionImportReport> {
    return invoke<DefinitionImportReport>('vocab_definition_import', { request });
  },

  importErrors(input: ErrorArchiveImportInput): Promise<ErrorImportReport> {
    return invoke<ErrorImportReport>('vocab_errors_import', { request: input });
  },

  previewErrorsImport(): Promise<void> {
    return invoke<void>('vocab_errors_import_preview');
  },

  browse(): Promise<BrowseData> {
    return invoke<BrowseData>('vocab_browse');
  },

  coachBrowse(): Promise<CoachArchiveData> {
    return invoke<CoachArchiveData>('vocab_coach_browse');
  },

  previewCoachArchive(request: CoachArchiveRequest): Promise<CoachArchivePlan> {
    return invoke<CoachArchivePlan>('vocab_coach_archive_preview', { request });
  },

  archiveCoachReview(request: CoachArchiveRequest): Promise<CoachArchivePlan> {
    return invoke<CoachArchivePlan>('vocab_coach_archive', { request });
  },
  submitReview(request: ReviewSubmitRequest): Promise<ReviewSubmitResult> {
    return thenSync(invoke<ReviewSubmitResult>('vocab_review_submit', { request }));
  },

  /** 同日复检 / 题目出错 / 笔误申诉：只写日志，不改复习状态。 */
  reviewEvent(request: ReviewEventRequest): Promise<ReviewEventResult> {
    return thenSync(invoke<ReviewEventResult>('vocab_review_event', { request }));
  },

  flaggedSurfaces(): Promise<FlaggedSurface[]> {
    return invoke<FlaggedSurface[]>('vocab_review_flagged');
  },

  /** 学习打卡：review_log 按天的条数（会同步，另一台设备上的复习也在里面）。 */
  reviewDays(limit = 400): Promise<{ date: string; count: number }[]> {
    return invoke<{ date: string; count: number }[]>('vocab_review_days', { limit });
  },

  updateReviewMetadata(request: ReviewMetadataRequest): Promise<ReviewMetadataResult> {
    return invoke<ReviewMetadataResult>('vocab_review_metadata_update', { request });
  },

  confirmInbox(request: InboxConfirmRequest): Promise<InboxConfirmResult> {
    return invoke<InboxConfirmResult>('vocab_inbox_confirm', { request });
  },

  /** 042 手动加词：同名词默认被拒，allowDuplicate 为 true 才再加一行。 */
  manualAdd(request: ManualAddRequest): Promise<ManualAddResult> {
    return invoke<ManualAddResult>('vocab_manual_add', { request });
  },

  /** 081 每日新词：候选池（认识 / 收下 / 以后再说）。 */
  pickList(): Promise<PickRow[]> {
    return invoke<PickRow[]>('wordpack_pick_list');
  },

  /** 认识 / 以后再说（批量）；079 的词汇量测试也用这个写「认识」。 */
  pickSet(items: { word: string; state: 'known' | 'later'; pack: string; date: string }[]): Promise<number> {
    return thenSync(invoke<number>('wordpack_pick_set', { items }));
  },

  /** 079 重测词汇量：清掉某个来源（如 test-estimate）自动记下的「认识」，返回清了几个；用户自己决定的不动。 */
  pickClearKnown(pack: string): Promise<number> {
    return thenSync(invoke<number>('wordpack_pick_clear_known', { pack }));
  },

  /** 收下：写进词库（待首考）、英英释义，并记进候选池。 */
  pickTake(request: { word: string; pack: string; pos: string; phonetic: string; chinese: string; english: string[]; issue: string; date: string }): Promise<{ id: string | null; definitionEnIds: number[]; source: string }> {
    return thenSync(invoke('wordpack_pick_take', { request }));
  },

  /** 081 学习计划（单行表，会同步）；没设置过返回 null。 */
  planGet(): Promise<{ packs: string[]; perDay: number; cardOn: boolean; updatedAt: string } | null> {
    return invoke('daily_plan_get');
  },

  planSet(plan: { packs: string[]; perDay: number; cardOn: boolean }): Promise<{ packs: string[]; perDay: number; cardOn: boolean; updatedAt: string }> {
    return thenSync(invoke('daily_plan_set', { plan }));
  },

  pickUndo(request: { word: string; previous: PickRow | null; takeId: string | null; definitionEnIds: number[] }): Promise<void> {
    return thenSync(invoke<void>('wordpack_pick_undo', { request }));
  },

  /** 040 词条笔记：只在本机存着，出题、判分、批改都不读。 */
  listNotes(): Promise<VocabNote[]> {
    return invoke<VocabNote[]>('vocab_notes');
  },

  addNote(request: NoteAddRequest): Promise<VocabNote> {
    return invoke<VocabNote>('vocab_note_add', { request });
  },

  updateNote(request: NoteUpdateRequest): Promise<VocabNote> {
    return invoke<VocabNote>('vocab_note_update', { request });
  },

  deleteNote(id: number): Promise<number> {
    return invoke<number>('vocab_note_delete', { request: { id } });
  },

  /** 043 我的例句：按词挂，只在本机存着，出题、判分都不读。 */
  listExamples(): Promise<VocabExample[]> {
    return invoke<VocabExample[]>('vocab_examples');
  },

  /** 给一个词存一句或几句；整批一个事务，有一句不合格就一句都不存。 */
  addExamples(request: ExampleAddRequest): Promise<VocabExample[]> {
    return invoke<VocabExample[]>('vocab_example_add', { request });
  },

  /** 078 英英释义：词典查来的 + 自己写的，按词挂。 */
  listDefinitionsEn(): Promise<VocabDefinitionEn[]> {
    return invoke<VocabDefinitionEn[]>('vocab_definitions_en');
  },

  /** 存一条或几条（同一个来源）；词典来的重复会被跳过，返回真正新存的。 */
  addDefinitionsEn(request: DefinitionEnAddRequest): Promise<VocabDefinitionEn[]> {
    return thenSync(invoke<VocabDefinitionEn[]>('vocab_definition_en_add', { request }));
  },

  /** 只能改自己写的。 */
  updateDefinitionEn(request: DefinitionEnUpdateRequest): Promise<VocabDefinitionEn> {
    return thenSync(invoke<VocabDefinitionEn>('vocab_definition_en_update', { request }));
  },

  deleteDefinitionEn(id: number): Promise<number> {
    return thenSync(invoke<number>('vocab_definition_en_delete', { request: { id } }));
  },

  listScenes(): Promise<ExampleScene[]> {
    return invoke<ExampleScene[]>('vocab_scenes');
  },

  setScenes(request: SceneSetRequest): Promise<ExampleScene[]> {
    return invoke<ExampleScene[]>('vocab_scene_set', { request });
  },

  /** 055 随手记：按时间倒序（新的在前），status 可筛「待整理 / 已整理」。 */
  listQuickNotes(status?: QuickNoteStatus): Promise<QuickNote[]> {
    return invoke<QuickNote[]>('quicknote_list', { status: status ?? null });
  },

  addQuickNote(request: QuickNoteAddRequest): Promise<QuickNote> {
    return thenSync(invoke<QuickNote>('quicknote_add', { request })).then(note => { notifyQuickNotesChanged(); return note; });
  },

  /** 只改正文。 */
  updateQuickNote(id: number, body: string): Promise<QuickNote> {
    return invoke<QuickNote>('quicknote_update', { request: { id, body } }).then(note => { notifyQuickNotesChanged(); return note; });
  },

  /** 标状态；destination 不传 = 不动去向，传空串 = 清掉去向。 */
  markQuickNote(id: number, status: QuickNoteStatus, destination?: string): Promise<QuickNote> {
    return invoke<QuickNote>('quicknote_mark', { request: { id, status, destination: destination ?? null } }).then(note => { notifyQuickNotesChanged(); return note; });
  },

  deleteQuickNote(id: number): Promise<number> {
    return invoke<number>('quicknote_delete', { request: { id } }).then(value => { notifyQuickNotesChanged(); return value; });
  },

  deleteExample(id: number): Promise<number> {
    return invoke<number>('vocab_example_delete', { request: { id } });
  },

  stats(): Promise<VocabStats> {
    return invoke<VocabStats>('vocab_stats');
  },

  async exportMarkdown(kind: ExportKind): Promise<VocabExportResult | null> {
    const selected = await save({
      defaultPath: exportFileName(kind),
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
    });
    if (typeof selected !== 'string') return null;
    return invoke<VocabExportResult>('vocab_export', { request: { kind, path: selected } });
  },
};
