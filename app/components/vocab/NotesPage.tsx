import React, { useState } from 'react';
import { Camera, ChevronRight, ListChecks } from 'lucide-react';
import BrowsePanel from './BrowsePanel';
import { openPartC } from '../../utils/vocab/partcNav';
import Lookable from '../Lookable';
import NoteHabitsDialog from './NoteHabitsDialog';
import { useT } from '../../utils/i18n';

// 117 首页「笔记」：大搜索框 + 我的笔记。搜索、详情、筛选都在 BrowsePanel 的 home 模式里。
export default function NotesPage({ onRecord }: { onRecord: () => void }) {
  const t = useT();
  const [habitsOpen, setHabitsOpen] = useState(false);
  return (
    <Lookable className="max-w-5xl mx-auto" addSource="词库">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold text-ink">{t('nav.notes')}</h1>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => setHabitsOpen(true)} data-testid="home-habits"
            className="press inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-line bg-page px-3 text-sm text-ink hover:border-ink/30">
            <ListChecks size={15} />我的记笔记习惯
          </button>
          <button type="button" onClick={onRecord} data-testid="home-record"
            className="press inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-line bg-page px-4 text-sm text-ink hover:border-ink/30">
            <Camera size={15} />录入笔记
          </button>
        </div>
      </div>
      {/* 119：期末 C 部分的固定入口。 */}
      <button type="button" onClick={openPartC} data-testid="home-partc" data-no-lookup=""
        className="press mb-3 flex min-h-[48px] w-full items-center justify-between gap-3 rounded-xl border border-clay/50 bg-clay-soft px-4 py-2 text-left">
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-ink">C 部分动笔前看一眼</span>
          <span className="block text-xs text-mute">我的规矩、改错、说明书语料和扩写练习</span>
        </span>
        <ChevronRight size={18} className="shrink-0 text-mute" />
      </button>
      <BrowsePanel active home hideImport onGoImport={() => {}} />
      {habitsOpen && <NoteHabitsDialog onClose={() => setHabitsOpen(false)} />}
    </Lookable>
  );
}
