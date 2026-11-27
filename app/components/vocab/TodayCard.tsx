import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check } from 'lucide-react';
import { useT, useLang } from '../../utils/i18n';
import { IS_MOBILE } from '../../utils/platform';
import { vocabApi } from '../../utils/vocab/api';
import { dueQueue, localToday } from '../../utils/vocab/due';
import { onVocabChanged } from '../../utils/vocab/manualAdd';
import { getPlan, onPlanChanged } from '../../utils/vocab/dailyWords';
import { deckCounts } from '../../utils/review';
import { useCards } from '../ReviewPage';
import { getAllVideoRecords } from '../../utils/videoStorage';
import { listWritingRecords, onWritingRecordsChanged } from '../../utils/writing/records';
import { onStudyLogChanged, readStudyLog } from '../../utils/studyLog';
import { getDailyStatus, onDailyStatus, requestDailyOpen, requestTodayGoto } from '../../utils/todayGoto';
import { VOCAB_DUE_EVENT } from './useVocabDueCount';
import {
  allDone, emptyCounts, gridOf, mergeDays, streakOf, tasksOf, writingDays,
  type DayCounts, type GridCell, type ReviewDayRow, type TaskId,
} from '../../utils/todayCard';

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LEVEL_CLASS = ['bg-shade', 'bg-accent/25', 'bg-accent/55', 'bg-accent'] as const;

interface Props {
  /** 点「开始复习」：vocab = 词库到期词（沿用到期面板的入口）；listening = 只有听力单词到期时去听力单词卡（电脑）。 */
  onReview: (which: 'vocab' | 'listening') => void;
}

/**
 * 101 词库页最上面的「今天」卡片：今天该做的几件事、连续天数、最近 12 周打卡小方格。
 * 手机只有词库，所以只有「今日新词」和「复习」两行；电脑多「精听一段」「写一道题」。
 */
export default function TodayCard({ onReview }: Props) {
  const t = useT();
  const lang = useLang();
  const [day, setDay] = useState(() => localToday());
  const [plan, setPlan] = useState(getPlan);
  const [, setDailyTick] = useState(0);
  const [vocabDue, setVocabDue] = useState<number | null>(null);
  const [reviewLog, setReviewLog] = useState<ReviewDayRow[]>([]);
  const [log, setLog] = useState(readStudyLog);
  const [writing, setWriting] = useState(() => writingDays(listWritingRecords()));
  const [lastVideo, setLastVideo] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const cards = useCards();
  const listeningDue = !IS_MOBILE && cards ? deckCounts(cards).word.due : 0;

  const load = useCallback(() => {
    const today = localToday();
    setDay(today);
    vocabApi.browse().then(data => setVocabDue(dueQueue(data.reviewWords, today).length)).catch(() => {});
    vocabApi.reviewDays(400).then(setReviewLog).catch(() => {});
    setLog(readStudyLog());
    setWriting(writingDays(listWritingRecords()));
    if (!IS_MOBILE) {
      getAllVideoRecords().then(records => setLastVideo(records.find(record => !record.importJob)?.id ?? null)).catch(() => {});
    }
  }, []);

  useEffect(() => {
    load();
    const offs = [
      onVocabChanged(load),
      onPlanChanged(() => setPlan(getPlan())),
      onDailyStatus(() => setDailyTick(n => n + 1)),
      onStudyLogChanged(() => setLog(readStudyLog())),
      onWritingRecordsChanged(() => setWriting(writingDays(listWritingRecords()))),
    ];
    const onCount = (event: Event) => setVocabDue((event as CustomEvent<number>).detail);
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    window.addEventListener(VOCAB_DUE_EVENT, onCount);
    window.addEventListener('focus', load);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      offs.forEach(off => off());
      window.removeEventListener(VOCAB_DUE_EVENT, onCount);
      window.removeEventListener('focus', load);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  const days = useMemo(() => mergeDays(log, reviewLog, writing), [log, reviewLog, writing]);
  const streak = useMemo(() => streakOf(days, day), [days, day]);
  const grid = useMemo(() => gridOf(days, day), [days, day]);
  const todayCounts: DayCounts = days[day] ?? emptyCounts();
  const daily = getDailyStatus();
  const dailyOn = plan.packs.length > 0 && plan.cardOn;
  const rows = tasksOf({ mobile: IS_MOBILE, dailyOn, dailyRemaining: daily.remaining, vocabDue, listeningDue, today: todayCounts });
  const finished = allDone(rows);
  const vocabCount = vocabDue ?? 0;

  const dateText = (date: string) => {
    const [, m, d] = date.split('-').map(Number);
    return t('today.dateShort', { m, d, mon: EN_MONTHS[m - 1] });
  };
  const countsText = (c: DayCounts) => {
    const parts = [
      c.review > 0 && t('today.cReview', { n: c.review }),
      c.listen > 0 && t('today.cListen', { n: c.listen }),
      c.words > 0 && t('today.cWords', { n: c.words }),
      c.write > 0 && t('today.cWrite', { n: c.write }),
    ].filter(Boolean);
    return parts.length ? parts.join(lang === 'zh' ? '、' : ', ') : t('today.cNone');
  };
  const cellText = (cell: GridCell) => `${dateText(cell.date)}${lang === 'zh' ? '：' : ': '}${countsText(cell.counts)}`;
  const tip = picked ?? '';

  const label = (id: TaskId): string => {
    if (id === 'words') return daily.remaining === 0 ? t('today.wordsDone') : t('today.words', { n: daily.remaining ?? '…' });
    if (id === 'review') {
      if (vocabDue === null) return t('today.reviewOnly', { n: '…' });
      if (vocabCount + listeningDue === 0) return t('today.reviewNone');
      return IS_MOBILE ? t('today.reviewOnly', { n: vocabCount }) : t('today.review', { n: vocabCount + listeningDue, a: vocabCount, b: listeningDue });
    }
    return t(id === 'listen' ? 'today.listen' : 'today.write');
  };
  const button = (id: TaskId): { text: string; run: () => void; disabled?: boolean } | null => {
    switch (id) {
      case 'words': return daily.remaining === 0 ? null : { text: t('today.btnWords'), run: requestDailyOpen };
      case 'review': return vocabCount + listeningDue === 0 ? null : { text: t('today.btnReview'), run: () => onReview(vocabCount > 0 ? 'vocab' : 'listening') };
      case 'listen': return { text: lastVideo ? t('today.btnListen') : t('today.btnListenNone'), run: () => requestTodayGoto(lastVideo ? { kind: 'resume', videoId: lastVideo } : { kind: 'video' }) };
      case 'write': return { text: t('today.btnWrite'), run: () => requestTodayGoto({ kind: 'writing' }) };
    }
  };

  const streakText = streak.days === 0 ? t('today.streakFirst') : streak.days === 1 ? t('today.streakOne') : t('today.streakMany', { n: streak.days });

  return (
    <section className="mb-3 rounded-2xl border border-line bg-page p-4 md:p-5" data-testid="today-card" aria-label={t('today.title')}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold text-ink">{t('today.title')} <span className="ml-1 text-xs font-normal text-mute" data-testid="today-date">{dateText(day)}</span></h2>
        <p className="text-sm font-medium text-ink" data-testid="today-streak" data-days={streak.days}>{streakText}</p>
      </div>
      {streak.atRisk && <p className="mt-0.5 text-right text-xs text-mute" data-testid="today-streak-hint">{t('today.streakAtRisk')}</p>}

      <div className="mt-3 md:flex md:items-start md:gap-6">
        <div className="min-w-0 md:flex-1">
          {finished && (
            <p className="fade-in mb-1 flex items-center gap-1.5 text-sm text-ink" data-testid="today-all-done"><Check size={15} className="text-success" />{t('today.allDone')}</p>
          )}
          <ul data-testid="today-tasks">
            {rows.map(row => {
              const btn = button(row.id);
              return (
                <li key={row.id} data-testid={`today-task-${row.id}`} data-done={row.done ? '1' : '0'} className="flex min-h-[44px] items-center gap-3 py-0.5">
                  <span aria-hidden="true" className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${row.done ? 'border-success bg-success text-white' : 'border-line bg-page'}`}>
                    {row.done && <Check size={12} strokeWidth={3} />}
                  </span>
                  <span className={`min-w-0 flex-1 text-sm ${row.done ? 'text-mute' : 'text-ink'}`}>{label(row.id)}</span>
                  {btn && (
                    <button type="button" onClick={btn.run} data-testid={`today-go-${row.id}`}
                      className="press min-h-[36px] shrink-0 whitespace-nowrap rounded-full border border-line bg-page px-3.5 text-sm text-ink hover:border-ink/30">{btn.text}</button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>

        <div className="mt-3 w-full max-w-[16rem] md:mt-0 md:w-[14rem] md:shrink-0" data-testid="today-grid-wrap">
          <div className="grid w-full grid-flow-col grid-rows-7 gap-[3px]" style={{ gridTemplateColumns: 'repeat(12, minmax(0, 1fr))' }}
            role="group" aria-label={t('today.gridLabel')} data-testid="today-grid">
            {grid.flat().map(cell => (
              <button key={cell.date} type="button" data-date={cell.date} data-level={cell.level} data-today={cell.today ? '1' : '0'} data-future={cell.future ? '1' : '0'}
                tabIndex={-1} disabled={cell.future} title={cellText(cell)} aria-label={cellText(cell)} onClick={() => setPicked(cellText(cell))}
                className={`aspect-square w-full rounded-[3px] ${cell.future ? 'bg-transparent' : LEVEL_CLASS[cell.level]} ${cell.today ? 'ring-1 ring-inset ring-ink' : ''}`} />
            ))}
          </div>
          <p className="mt-1.5 min-h-[1rem] text-xs text-mute" data-testid="today-grid-tip" aria-live="polite">{tip || t('today.gridLabel')}</p>
        </div>
      </div>
    </section>
  );
}
