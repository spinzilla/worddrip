import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { AppState, PracticeMode, VideoRecord, LearningMode, BlurPlaybackMode } from './types';
import ReviewPage from './components/ReviewPage';
import Settings from './components/Settings';
import Home from './components/Home';
import Shell from './components/Shell';
import Studio from './components/Studio';
import WatchPage from './components/WatchPage';
import CustomPanel, { PanelChoice, nextPick, paceOf, resumeChoice } from './components/CustomPanel';
import VocabPage from './components/vocab/VocabPage';
import NotesPage from './components/vocab/NotesPage';
import PartCPage from './components/vocab/PartCPage';
import { onOpenPartC } from './utils/vocab/partcNav';
import { requestSearchFocus } from './utils/vocab/homeSearch';
import { hideWindow, startSummon } from './utils/summon';
import CoachPage from './components/coach/CoachPage';
import { Listen, PodcastPicker, ProHost, Reader, StarterHost, podcastRate } from '@pro';
import type { ReadBy } from './utils/storage';
import { DialogHost, dialog } from './components/Dialog';

import { startAutoCheck } from './utils/update';
import { PracticeProvider } from './hooks/usePracticeContext';
import { useVideoHistory } from './hooks/useVideoHistory';
import { usePracticeSession } from './hooks/usePracticeSession';
import { useAnkiIntegration } from './hooks/useAnkiIntegration';
import { useSavedLines } from './hooks/useSavedLines';
import { useVideoController } from './hooks/useVideoController';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { usePracticeActions } from './hooks/usePracticeActions';
import * as VideoStorage from './utils/videoStorage';
import { fileNameFromPath, isAudioRecord, pathExists, pickVideoPath, videoSrcFromPath } from './utils/desktop';
import { parseSRT } from './utils/srtParser';
import { t, useLang } from './utils/i18n';
import { markInterruptedJobs, startImportListener } from './utils/importJob';
import { isDefault, loose, matches } from './utils/shortcuts';
import { getLoop, setLoopOn, useLoop } from './utils/loop';
import { countLine } from './utils/today';
import { logStudy } from './utils/studyLog';
import { onTodayGoto } from './utils/todayGoto';
import { deleteCards, keepOrphans, orphanCards } from './utils/review';
import { startClips } from './utils/clips';
import { CustomConfig, CustomPick } from './utils/customPick';
import { setCustomPos, setLastWay } from './utils/storage';
import ManualAddHost from './components/vocab/ManualAddHost';
import OnboardingHost from './components/vocab/Onboarding';
import SettingsRestorePrompt from './components/SettingsRestorePrompt';
import { NoteJobToast } from './components/vocab/NoteJobUI';
import { requestOpenInbox } from './utils/vocab/noteJob';
import { startAutoSync } from './utils/sync';
import { onGotoSyncSettings } from './components/SyncStatus';
import { onGotoDailySettings } from './utils/vocab/dailyWords';
import QuickNoteHost from './components/QuickNoteHost';
import AiPanelHost from './components/ai/AiPanel';
import { registerNoteSource } from './utils/quicknote/context';
import { IS_MOBILE, IS_WINDOWS } from './utils/platform';

let orphansAsked = false; // StrictMode runs effects twice in dev
async function askAboutOrphans() {
  if (orphansAsked) return;
  orphansAsked = true;
  const cards = await orphanCards();
  if (!cards.length) return;
  const names = [...new Set(cards.map(c => c.videoName))];
  const ok = await dialog.confirm(
    t('app.orphansTitle', { n: cards.length }),
    t('app.orphansBody', { names: names.slice(0, 3).join(' · ') + (names.length > 3 ? ' …' : '') }),
    { ok: t('app.orphansOk'), cancel: t('app.orphansKeep'), danger: true },
  );
  if (ok) await deleteCards(cards.map(c => c.id));
  else if (ok === false) keepOrphans(cards.map(c => c.id)); // dismissed: ask again next launch
}

export default function App() {
  const lang = useLang();
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);

  // Cards left by videos deleted in older versions: ask once whether they go too.
  useEffect(() => { askAboutOrphans().catch(console.error); }, []);
  useEffect(() => { startAutoSync(); return onGotoSyncSettings(() => setAppState(AppState.SETTINGS)); }, []);
  useEffect(() => onGotoDailySettings(() => setAppState(AppState.SETTINGS)), []);
  // 077：启动约 10 秒后查一次新版本，之后每 6 小时一次（设置里可关）。
  useEffect(() => startAutoCheck(), []);

  // Cards' own clips: fill in what's missing, now and after card changes (utils/clips.ts).
  useEffect(() => { if (!IS_MOBILE) return startClips(); }, []);

  useEffect(() => {
    if (IS_MOBILE) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      try {
        await markInterruptedJobs();
      } catch (err) {
        console.error(err);
      }
      try {
        const fn = await startImportListener();
        if (cancelled) fn();
        else unlisten = fn;
      } catch (err) {
        console.error(err);
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const [appState, setAppState] = useState<AppState>(AppState.NOTES); // 117：打开就是笔记页
  // Which shelf a page returns to: the videos, or the podcast tab.
  const homeRef = useRef<AppState.UPLOAD | AppState.PODCASTS>(AppState.UPLOAD);
  if (appState === AppState.UPLOAD || appState === AppState.PODCASTS) homeRef.current = appState;
  const goHome = () => setAppState(homeRef.current);
  const [homeEmpty, setHomeEmpty] = useState(false); // no videos yet: the top bar drops its add button
  const [addAsked, setAddAsked] = useState(false); // the top bar's "+": Home opens its add dialog
  const [videoFileName, setVideoFileName] = useState<string | null>(null);
  const [learningMode, setLearningMode] = useState<LearningMode>(LearningMode.DICTATION);
  const [blurPlaybackMode, setBlurPlaybackModeState] = useState<BlurPlaybackMode>(BlurPlaybackMode.SENTENCE_BY_SENTENCE);
  const [showComplete, setShowComplete] = useState(false);
  // The start-of-practice panel, and the custom set being practised (null = section by section).
  const [panel, setPanel] = useState<{ record: VideoRecord; lm: LearningMode; read?: number } | null>(null);
  type CustomSession = { record: VideoRecord; lm: LearningMode; cfg: CustomConfig; watch: Set<number>; end: number };
  const [custom, setCustom] = useState<CustomSession | null>(null);
  const [watching, setWatching] = useState<VideoRecord | null>(null); // watch mode's video, its path checked
  const [reading, setReading] = useState<{ record: VideoRecord; lm: LearningMode; by: ReadBy } | null>(null); // the reader's, likewise
  const [listening, setListening] = useState<{ record: VideoRecord; lm: LearningMode } | null>(null); // no picture: listen instead of watch
  const customRef = useRef<CustomSession | null>(null);
  // Every write of the record's section progress goes through here, so a custom
  // set can never move the shelf's "part 3 of 12" or where "continue" lands.
  const saveProgress = useCallback((id: string, subIndex: number, sectionIndex: number, done?: number) => {
    if (!customRef.current) VideoStorage.updateProgress(id, subIndex, sectionIndex, done);
  }, []);

  const {
    currentVideoId, setCurrentVideoId, createVideoRecord,
    getSubtitleFileFromRecord,
  } = useVideoHistory();

  const {
    fullSubtitles, subtitles, sections, currentSectionIndex, currentSubtitleIndex, mode,
    showSectionComplete, shouldAutoAdvance,
    setSubtitles, setCurrentSectionIndex, setCurrentSubtitleIndex, setMode, setShowSectionComplete, setShouldAutoAdvance,
    switchSection, handleContinue: practiceHandleContinue, handleNextSection, initializePractice,
  } = usePracticeSession({ videoId: currentVideoId, appState });

  const {
    savedIds, showSavedList, savedItems, setShowSavedList,
    toggleSave: savedLinesToggleSave, deleteSavedItem: savedLinesDeleteSavedItem,
    isCurrentSaved: savedLinesIsCurrentSaved,
  } = useSavedLines({ videoId: currentVideoId, fullSubtitles, videoFileName });

  const finishPractice = useCallback(() => {
    setShowComplete(true);
    const c = customRef.current;
    if (c) setCustomPos(c.record.id, c.end);
    else if (currentVideoId) saveProgress(currentVideoId, fullSubtitles.length, currentSectionIndex);
  }, [currentVideoId, fullSubtitles.length, currentSectionIndex, saveProgress]);

  const loopOkRef = useRef<() => boolean>(() => true);
  const toggleLoopRef = useRef(() => {});

  const {
    videoRef, videoSrc, setVideoSrc, isPlaying, volume, playbackSpeed, progress,
    setIsPlaying, setVolume, setPlaybackSpeed, togglePlay,
    handleProgressSeek: videoPlayerHandleProgressSeek, handleReplayCurrent,
  } = useVideoController({
    subtitles, currentSubtitleIndex, mode, shouldAutoAdvance, learningMode, blurPlaybackMode,
    watch: custom?.watch.size ? custom.watch : null,
    jumpGaps: !!custom && custom.cfg.others === 'skip',
    onModeChange: setMode,
    onAutoAdvance: () => {
      // Continuous blur play and watch-only lines roll past on their own; those aren't practised.
      const watched = !!custom?.watch.has(subtitles[currentSubtitleIndex]?.id);
      if (!watched && !(learningMode === LearningMode.BLUR && blurPlaybackMode === BlurPlaybackMode.CONTINUOUS)) { countLine(); logStudy('listen'); }
      if (currentSubtitleIndex < subtitles.length - 1) {
        setCurrentSubtitleIndex(prev => prev + 1);
        setMode(PracticeMode.LISTENING);
        setAnkiStatus('idle');
      } else if (currentSectionIndex < sections.length - 1) {
        setShowSectionComplete(true);
      } else {
        finishPractice();
      }
    },
    onShouldAutoAdvanceChange: setShouldAutoAdvance,
    loopOk: () => loopOkRef.current(),
  });

  const {
    ankiConfig, ankiStatus, setAnkiStatus,
    handleAddToAnki: ankiHandleAddToAnki, handleWordToAnki: ankiHandleWordToAnki, reloadConfig: reloadAnkiConfig,
  } = useAnkiIntegration({ videoRef, videoFileName, videoId: currentVideoId });

  // Settings autosaves; pick the latest Anki config up whenever we leave that page.
  useEffect(() => {
    if (appState !== AppState.SETTINGS) reloadAnkiConfig();
  }, [appState, reloadAnkiConfig]);

  // Progress autosave (% is measured across the whole video, not just this section).
  // A custom set only remembers the line it is on, so quitting resumes there.
  useEffect(() => {
    if (!currentVideoId || appState !== AppState.PRACTICE || showComplete) return;
    if (customRef.current) {
      const sub = subtitles[currentSubtitleIndex];
      if (sub) setCustomPos(customRef.current.record.id, sub.startTime);
    } else if (currentSubtitleIndex > 0) {
      const before = sections.slice(0, currentSectionIndex).reduce((n, s) => n + s.subtitles.length, 0);
      saveProgress(currentVideoId, currentSubtitleIndex, currentSectionIndex, before + currentSubtitleIndex);
    }
  }, [currentSubtitleIndex, currentSectionIndex, currentVideoId, appState, showComplete, sections, subtitles, saveProgress]);

  // --- Starting a session ---

  const startPractice = async (
    videoName: string, videoPath: string, sf: File, lm: LearningMode, bpm: BlurPlaybackMode,
    startIndex?: number, startSectionIndex?: number, videoId?: string, pick?: number[], stale?: () => boolean,
  ) => {
    let subText: string;
    try {
      subText = await sf.text();
    } catch {
      dialog.alert(t('app.subtitleReadFailTitle'), t('app.subtitleReadFailBody'));
      return;
    }
    if (stale?.()) return;
    const result = initializePractice(subText, startIndex, startSectionIndex, pick);
    if (!result) {
      dialog.alert(t('app.noSubtitlesTitle'), t('app.noSubtitlesBody', { name: sf.name }));
      return;
    }

    setLearningMode(lm);
    setBlurPlaybackModeState(bpm);

    let recordId = videoId;
    if (!recordId) {
      try {
        const record = await createVideoRecord(videoName, sf, subText, result.parsed.length, { learningMode: lm, blurPlaybackMode: bpm, videoPath });
        recordId = record.id;
      } catch (error) {
        console.error('Failed to save video record:', error);
      }
    }

    setVideoFileName(videoName);
    setIsPlaying(false);
    setCurrentVideoId(recordId || null);
    setVideoSrc(videoSrcFromPath(videoPath));
    setShowComplete(false);
    setAppState(AppState.PRACTICE);
  };

  // Only the latest start wins: two starts in quick succession must not mix one
  // video's lines with the other's custom session.
  const launchRef = useRef(0);
  // Every way into practice lands here. A podcast episode goes straight to intensive listening, a video
  // started before starts the same way again (docs/watch.md); else the panel asks ("…" → another way opens it).
  const handleResume = (record: VideoRecord, lm: LearningMode, practiceOnly = false) => {
    if (record.importJob) return;
    if (record.podcast && Listen) return void openPractice(record, lm, { kind: 'listen' }).catch(console.error);
    const launch = ++launchRef.current;
    resumeChoice(record, lm, practiceOnly).catch(() => null).then(choice => {
      if (launchRef.current !== launch) return;
      if (choice) openPractice(record, lm, choice); else setPanel({ record, lm });
    });
  };
  const otherWay = (r: VideoRecord) => setPanel({ record: r, lm: r.learningMode ?? LearningMode.DICTATION });
  const openPractice = async (record: VideoRecord, lm: LearningMode, choice: PanelChoice) => {
    const launch = ++launchRef.current;
    const stale = () => launchRef.current !== launch;
    try {
      let videoPath = record.videoPath;
      if (!videoPath || !(await pathExists(videoPath))) {
        const ok = await dialog.confirm(t('app.pickVideoTitle'), t('app.pickVideoBody', { name: record.videoFileName }), { ok: t('app.pickVideoOk') });
        if (!ok) return;
        const picked = await pickVideoPath();
        if (!picked) return;
        videoPath = picked;
        await VideoStorage.patchVideoRecord(record.id, { videoPath });
      }

      if (choice.kind === 'watch' || choice.kind === 'listen' || choice.kind === 'read') {
        if (stale()) return;
        if (parseSRT(record.subtitleText).length === 0) {
          dialog.alert(t('app.noSubtitlesTitle'), t('app.noSubtitlesBody', { name: record.videoFileName }));
          return;
        }
        // Reading comes before practice: the record is left as it is.
        if (choice.kind === 'read') {
          setReading({ record: { ...record, videoPath }, lm, by: choice.by });
          setAppState(AppState.READ);
          return;
        }
        // Watching (or listening) moves the video up the shelf; its practice mode and progress stay.
        VideoStorage.patchVideoRecord(record.id, { lastPracticed: Date.now() }).catch(console.error);
        if (!record.podcast) setLastWay(record.id, 'watch');
        if (choice.kind === 'listen') {
          setListening({ record: { ...record, videoPath }, lm });
          setAppState(AppState.LISTEN);
          return;
        }
        setWatching({ ...record, videoPath });
        setAppState(AppState.WATCH);
        return;
      }

      if (record.learningMode !== lm) await VideoStorage.patchVideoRecord(record.id, { learningMode: lm });
      if (!record.podcast) setLastWay(record.id, choice.kind === 'custom' ? 'custom' : 'all');
      if (stale()) return;
      const bpm = record.blurPlaybackMode ?? BlurPlaybackMode.SENTENCE_BY_SENTENCE;
      if (choice.kind === 'custom') {
        const { lines, practise } = choice.pick;
        const keep = new Set(practise);
        const subs = parseSRT(record.subtitleText);
        const session: CustomSession = {
          record: { ...record, videoPath }, lm, cfg: choice.cfg,
          watch: new Set(lines.filter(i => !keep.has(i)).map(i => subs[i].id)),
          end: subs[lines[lines.length - 1]].endTime,
        };
        customRef.current = session;
        setCustom(session);
        // The shelf's "last practised" moves; its section progress does not.
        VideoStorage.patchVideoRecord(record.id, { lastPracticed: Date.now() }).catch(console.error);
        await startPractice(record.videoFileName, videoPath, getSubtitleFileFromRecord(record), lm, bpm, 0, 0, record.id, lines, stale);
        return;
      }
      customRef.current = null;
      setCustom(null);
      const finished = record.completionRate >= 100;
      await startPractice(
        record.videoFileName, videoPath, getSubtitleFileFromRecord(record), lm, bpm,
        finished ? 0 : record.currentSubtitleIndex, finished ? 0 : record.currentSectionIndex, record.id, undefined, stale,
      );
    } catch (error) {
      console.error('Failed to continue from library:', error);
      dialog.alert(t('app.openVideoFailTitle'), t('app.openVideoFailBody'));
    }
  };

  const setBlurPlaybackMode = (bpm: BlurPlaybackMode) => {
    setBlurPlaybackModeState(bpm);
    if (currentVideoId) VideoStorage.patchVideoRecord(currentVideoId, { blurPlaybackMode: bpm });
  };

  const {
    handleSkip, toggleSaveCurrent, handleAddToAnki, handleWordToAnki, deleteSavedItem, jumpToSaved,
    handleProgressSeek, handleInputComplete, handleContinue, handleNextSectionClick, handleAddToAnkiShortcut,
  } = usePracticeActions({
    subtitles, fullSubtitles, currentSubtitleIndex, sections, currentSectionIndex, mode, ankiStatus,
    setCurrentSubtitleIndex, setCurrentSectionIndex, setMode, setAnkiStatus, setSubtitles, setShowSavedList,
    videoRef, setIsPlaying, switchSection,
    savedLinesToggleSave, savedLinesDeleteSavedItem, ankiHandleAddToAnki, ankiHandleWordToAnki,
    practiceHandleContinue, handleNextSection,
    onPracticeComplete: finishPractice,
    videoPlayerHandleProgressSeek,
  });

  // While "break it down" is on, every way of replaying (Shift+Space, Space,
  // the transport's replay button) plays the current step's clip instead.
  const stepReplayRef = useRef<(() => void) | null>(null);
  const setStepReplay = useCallback((play: (() => void) | null) => { stepReplayRef.current = play; }, []);
  const replayCurrent = useCallback((autoAdvanceAfter?: boolean, fromRatio?: number, toRatio?: number) => {
    if (stepReplayRef.current) stepReplayRef.current();
    else handleReplayCurrent(autoAdvanceAfter, fromRatio, toRatio);
  }, [handleReplayCurrent]);
  // The line loop waits while a breakdown step or an Anki recording owns playback.
  loopOkRef.current = () => !stepReplayRef.current && ankiStatus !== 'recording';
  const blurContinuous = learningMode === LearningMode.BLUR && blurPlaybackMode === BlurPlaybackMode.CONTINUOUS;
  // Turning it on while the line sits stopped plays it straight away.
  const toggleLoop = () => {
    if (blurContinuous) return;
    const on = !getLoop().on;
    setLoopOn(on);
    if (on && !isPlaying && mode !== PracticeMode.FEEDBACK) replayCurrent();
  };
  toggleLoopRef.current = toggleLoop;
  const togglePlayOrStep = useCallback(() => {
    if (stepReplayRef.current && !isPlaying) stepReplayRef.current();
    else togglePlay();
  }, [togglePlay, isPlaying]);

  // 101 词库页「今天」卡片的跳转：回视频页 / 接着练最近的视频 / 去写作练习。
  const todayGotoRef = useRef<(go: import('./utils/todayGoto').TodayGoto) => void>(() => {});
  todayGotoRef.current = go => {
    if (go.kind === 'writing') {
      try { localStorage.setItem('english-studio.coach.tab', 'writing'); } catch { /* 记不住就落在上次的标签 */ }
      setAppState(AppState.COACH);
    } else if (go.kind === 'video') {
      goHome();
    } else {
      VideoStorage.getVideoRecord(go.videoId).then(record => {
        if (record) handleResume(record, record.learningMode ?? LearningMode.DICTATION); else goHome();
      }).catch(() => goHome());
    }
  };
  useEffect(() => onTodayGoto(go => todayGotoRef.current(go)), []);
  const exitPractice = () => { setShowComplete(false); goHome(); customRef.current = null; setCustom(null); };

  // 119 「C 部分动笔前看一眼」：从笔记页或词库页进，「返回」回到进来的那一页。
  const partcFrom = useRef(AppState.NOTES);
  const openPartCRef = useRef(() => {});
  openPartCRef.current = () => { if (appState !== AppState.PARTC) partcFrom.current = appState; setAppState(AppState.PARTC); };
  useEffect(() => onOpenPartC(() => openPartCRef.current()), []);

  // 117 全局呼出快捷键（Windows）：跳到笔记页并让搜索框聚焦全选；本来就停在笔记页最前面时送回后台。
  const summonRef = useRef<(wasFront: boolean) => void>(() => {});
  const summonedRef = useRef(false); // 这次是快捷键叫出来的：Esc 也能送回后台
  summonRef.current = wasFront => {
    if (wasFront && appState === AppState.NOTES) { summonedRef.current = false; hideWindow(); return; }
    if (ankiStatus === 'recording') return; // 正在录 Anki 片段，不打断
    if (appState === AppState.PRACTICE) exitPractice();
    setWatching(null); setReading(null); setListening(null); setPanel(null);
    setAppState(AppState.NOTES);
    summonedRef.current = true;
    requestSearchFocus();
  };
  useEffect(() => (IS_WINDOWS ? startSummon(front => summonRef.current(front)) : undefined), []);
  useEffect(() => { if (appState !== AppState.NOTES) summonedRef.current = false; }, [appState]);
  useEffect(() => {
    if (!IS_WINDOWS) return undefined;
    const onKey = (e: KeyboardEvent) => {
      // 有弹层时 Esc 留给弹层自己关。
      if (e.key !== 'Escape' || !summonedRef.current || e.isComposing || document.querySelector('[role=dialog]')) return;
      e.preventDefault(); // 搜索框默认会清空内容，这里要留着
      summonedRef.current = false;
      hideWindow();
    };
    const onBlur = () => { summonedRef.current = false; };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('blur', onBlur); };
  }, []);

  // "Next set" on the custom done overlay: same choices, from where this set ended.
  const nextSet = async () => {
    const c = customRef.current;
    if (!c) return;
    const pick = await nextPick(c.record, c.cfg, paceOf(c.lm, blurPlaybackMode));
    if (customRef.current !== c) return; // left the page meanwhile
    // The playback style may have changed mid-set (the record snapshot predates it).
    if (pick) openPractice({ ...c.record, blurPlaybackMode }, c.lm, { kind: 'custom', cfg: c.cfg, pick });
    else exitPractice();
  };

  // "That's enough for today" from the section-done overlay. The autosave has
  // us parked on the last line of the finished section, so resuming there would
  // replay that line and pop the same overlay again; park at the top of the
  // next section instead.
  const stopAfterSection = () => {
    const next = Math.min(currentSectionIndex + 1, sections.length - 1);
    if (currentVideoId) {
      const done = sections.slice(0, next).reduce((n, s) => n + s.subtitles.length, 0);
      saveProgress(currentVideoId, 0, next, done);
    }
    setShowSectionComplete(false);
    exitPractice();
  };
  const restartPractice = () => {
    setShowComplete(false);
    switchSection(0, videoRef, setIsPlaying);
    if (currentVideoId) saveProgress(currentVideoId, 0, 0);
  };

  // --- Keyboard ---
  // Recording an Anki clip plays the video itself: nothing may move or pause it meanwhile.
  const recording = ankiStatus === 'recording';
  const loopOn = useLoop().on;
  const unlessRecording = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => { if (!recording) fn(...a); };
  const inPractice = appState === AppState.PRACTICE && !showSectionComplete && !showComplete && !recording;
  const blurStepPaused = learningMode === LearningMode.BLUR && blurPlaybackMode === BlurPlaybackMode.SENTENCE_BY_SENTENCE && (!isPlaying || loopOn); // a looping line never stops by itself

  const keyboardShortcuts = useMemo(() => ([
    { preventDefault: true, condition: (e: KeyboardEvent) => inPractice && matches(e, 'dict.replay'), handler: () => replayCurrent() },
    { preventDefault: true, allowInEditable: false, condition: (e: KeyboardEvent) => inPractice && (matches(e, 'dict.play') || (isDefault('dict.play') && e.code === 'Space' && !e.shiftKey)), handler: () => togglePlayOrStep() },
    { preventDefault: true, allowInEditable: false, condition: (e: KeyboardEvent) => inPractice && (mode === PracticeMode.FEEDBACK || blurStepPaused) && loose(e, 'dict.continue', 'dictOut'), handler: () => handleContinue() },
    { preventDefault: true, condition: (e: KeyboardEvent) => inPractice && matches(e, 'dict.loop'), handler: () => toggleLoopRef.current() },
    { preventDefault: true, condition: (e: KeyboardEvent) => inPractice && matches(e, 'dict.prev'), handler: () => handleSkip('prev') },
    { preventDefault: true, condition: (e: KeyboardEvent) => inPractice && matches(e, 'dict.next'), handler: () => handleSkip('next') },
    { preventDefault: true, condition: (e: KeyboardEvent) => inPractice && matches(e, 'dict.skipLine'), handler: () => handleSkip('next') },
    { condition: (e: KeyboardEvent) => inPractice && matches(e, 'dict.anki'), handler: (e: KeyboardEvent) => handleAddToAnkiShortcut(e) },
    // In a blank DictationLine handles these (from / just that word); anywhere else there's no current word, so replay the line.
    { preventDefault: true, condition: (e: KeyboardEvent) => inPractice && (matches(e, 'dict.playFrom') || matches(e, 'dict.playWord')), handler: () => replayCurrent() },
  ]), [inPractice, mode, blurStepPaused, replayCurrent, togglePlayOrStep, handleContinue, handleSkip, handleAddToAnkiShortcut]);

  useKeyboardShortcuts(keyboardShortcuts);

  // --- Render ---

  const currentSub = subtitles[currentSubtitleIndex];

  // 055 随手记：听写页按 Ctrl+J 时读当前字幕句和时间点，并暂停/恢复视频。
  const noteLive = useRef({ sub: currentSub, name: videoFileName, id: currentVideoId, playing: isPlaying, recording });
  noteLive.current = { sub: currentSub, name: videoFileName, id: currentVideoId, playing: isPlaying, recording };
  useEffect(() => {
    if (appState !== AppState.PRACTICE) return undefined;
    return registerNoteSource({
      snapshot: () => {
        const n = noteLive.current;
        return { kind: 'dictation', text: n.sub?.text, videoId: n.id ?? undefined, videoName: n.name ?? undefined, time: n.sub?.startTime };
      },
      pause: () => {
        const v = videoRef.current;
        if (!v || !noteLive.current.playing || noteLive.current.recording) return false;
        v.pause();
        setIsPlaying(false);
        return true;
      },
      resume: () => {
        const v = videoRef.current;
        if (!v) return;
        setIsPlaying(true);
        v.play().catch(() => setIsPlaying(false));
      },
    });
  }, [appState, videoRef, setIsPlaying]);

  const page = appState === AppState.WATCH && watching ? (
    <WatchPage key={watching.id} record={watching} onExit={() => { setWatching(null); goHome(); }} />
  ) : appState === AppState.LISTEN && listening && Listen ? (
    <Listen key={listening.record.id} record={listening.record} onExit={() => { setListening(null); goHome(); }}
      onPractice={() => { setListening(null); goHome(); setPanel(listening); }}
      onOpen={r => { setListening(null); goHome(); handleResume(r, r.learningMode ?? LearningMode.DICTATION); }} />
  ) : appState === AppState.READ && reading && Reader ? (
    // Done reading: back to the panel to pick how to practise.
    <Reader key={reading.record.id} record={reading.record} by={reading.by}
      onExit={n => { setReading(null); goHome(); setPanel({ record: reading.record, lm: reading.lm, read: n }); }} />
  ) : appState !== AppState.PRACTICE ? (
    <Shell active={appState} onNav={setAppState} podcasts={!!PodcastPicker} hideAdd={appState === AppState.NOTES || appState === AppState.PARTC || appState === AppState.VOCAB ||appState === AppState.COACH || (appState === homeRef.current && homeEmpty)} onAdd={() => { setAppState(appState === AppState.PODCASTS ? AppState.PODCASTS : AppState.UPLOAD); setAddAsked(true); }}>
      {appState === AppState.SETTINGS ? <Settings /> :
       appState === AppState.NOTES ? <NotesPage onRecord={() => { requestOpenInbox(); setAppState(AppState.VOCAB); }} /> :
       appState === AppState.VOCAB ? <VocabPage /> :
       appState === AppState.PARTC ? <PartCPage onBack={() => setAppState(partcFrom.current)} /> :
       appState === AppState.COACH ? <CoachPage /> :
       appState === AppState.LIBRARY ? <ReviewPage key="line" deck="line" /> :
       appState === AppState.PODCASTS && PodcastPicker ? (
        <Home key="podcasts" onResume={handleResume} onOtherWay={otherWay} onEmptyChange={setHomeEmpty} addAsked={addAsked} onAddHandled={() => setAddAsked(false)} podcasts={{
          empty: <PodcastPicker onOpen={r => handleResume(r, r.learningMode ?? LearningMode.DICTATION)} />,
          add: close => <PodcastPicker onClose={close} onOpen={r => handleResume(r, r.learningMode ?? LearningMode.DICTATION)} />,
          rate: podcastRate,
        }} />
       ) :
       <Home key="videos" onResume={handleResume} onOtherWay={otherWay} onEmptyChange={setHomeEmpty} addAsked={addAsked} onAddHandled={() => setAddAsked(false)} />}
    </Shell>
  ) : (
    <PracticeProvider
      practice={{
        videoId: currentVideoId,
        subtitles, fullSubtitles, sections, currentSectionIndex, currentSubtitleIndex, mode,
        showSectionComplete, showComplete, learningMode, blurPlaybackMode,
        videoName: videoFileName || 'Video',
        watch: custom ? custom.watch : null,
      }}
      video={{ videoRef, videoSrc, isPlaying, volume, playbackSpeed, progress }}
      saved={{ savedIds, showSavedList, savedItems, isCurrentSaved: savedLinesIsCurrentSaved(currentSub) }}
      anki={{ ankiConfig, ankiStatus }}
      actions={{
        onExit: exitPractice,
        onRestart: restartPractice,
        onNextSet: nextSet,
        onSwitchSection: unlessRecording((index: number) => switchSection(index, videoRef, setIsPlaying)),
        onToggleSavedList: setShowSavedList,
        onTogglePlay: unlessRecording(togglePlayOrStep),
        onReplayCurrent: unlessRecording(replayCurrent),
        onToggleLoop: unlessRecording(toggleLoop),
        onSetStepReplay: setStepReplay,
        onSkip: unlessRecording(handleSkip),
        onProgressSeek: unlessRecording(handleProgressSeek),
        onToggleSaveCurrent: toggleSaveCurrent,
        onAddToAnki: handleAddToAnki,
        onWordToAnki: handleWordToAnki,
        onNextSection: unlessRecording(handleNextSectionClick),
        onStopAfterSection: stopAfterSection,
        onSetShowSectionComplete: setShowSectionComplete,
        onSetVolume: setVolume,
        onSetPlaybackSpeed: setPlaybackSpeed,
        onInputComplete: handleInputComplete,
        onContinue: unlessRecording(handleContinue),
        onDeleteSavedItem: deleteSavedItem,
        onJumpToSaved: unlessRecording(jumpToSaved),
        onSetBlurPlaybackMode: setBlurPlaybackMode,
      }}
    >
      <Studio />
    </PracticeProvider>
  );

  return (
    <>
      {page}
      {panel && (
        <CustomPanel record={panel.record} pace={paceOf(panel.lm, panel.record.blurPlaybackMode)} read={panel.read}
          onCancel={() => setPanel(null)} onStart={choice => { setPanel(null); openPractice(panel.record, panel.lm, choice); }} />
      )}
      {ProHost && <ProHost />}
      {StarterHost && <StarterHost here={appState === AppState.PODCASTS} onOpen={r => handleResume(r, r.learningMode ?? LearningMode.DICTATION)}
        onLand={() => setAppState(s => (s === AppState.UPLOAD ? AppState.PODCASTS : s))} />}
      
      <DialogHost />
      {/* 083：本机设置像是被清空、但数据目录里有快照时，问要不要恢复。 */}
      <SettingsRestorePrompt />
      {/* 042：手动加词表单和「已在词库」详情，任何页面的查词卡都能打开。 */}
      <ManualAddHost />
      <OnboardingHost onFinished={() => setAppState(AppState.VOCAB)} />
      {/* 073：录笔记识别全部结束、而用户在别的页面时的提示条。 */}
      <NoteJobToast onGo={() => { requestOpenInbox(); setAppState(AppState.VOCAB); }} />
      {/* 055：随手记快捷框（Ctrl+J），所有页面都有。 */}
      {!IS_MOBILE && <QuickNoteHost />}
      {/* 091：AI 小窗（电脑右侧栏 / 浮层，手机抽屉）；看视频、精听、阅读这些全屏页不挂。 */}
      <AiPanelHost enabled={![AppState.WATCH, AppState.LISTEN, AppState.READ, AppState.PRACTICE].includes(appState)} />
    </>
  );
}
