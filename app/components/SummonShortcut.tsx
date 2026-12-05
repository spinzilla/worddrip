import React, { useEffect, useState } from 'react';
import { Btn } from './ui';
import { useT } from '../utils/i18n';
import { comboFromEvent, formatSummon, SUMMON_DEFAULT } from '../utils/summonKeys';
import { applySummon, pauseSummon, resumeSummon, useSummon } from '../utils/summon';

// 设置 → 快捷键最上面：全局呼出搜索（117，只有 Windows 桌面）。
export default function SummonShortcut({ onSaved }: { onSaved: () => void }) {
  const t = useT();
  const { combo, error } = useSummon();
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState<'' | 'needMod' | 'unsupported'>('');
  const apply = (next: string) => { setHint(''); applySummon(next).then(ok => { if (ok) onSaved(); }); };

  useEffect(() => {
    if (!recording) return undefined;
    let chosen = false;
    pauseSummon();
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') { setRecording(false); setHint(''); return; }
      const result = comboFromEvent(e);
      if (!result) return;
      if ('error' in result) { setHint(result.error); return; }
      chosen = true;
      setRecording(false);
      apply(result.combo);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (!chosen) resumeSummon();
    };
  }, [recording]);

  const problem = hint || error;
  return (
    <div className="border-b border-line pb-3" data-testid="summon-setting">
      <div className="flex items-center justify-between gap-3 flex-wrap text-sm">
        <span className="font-medium text-ink">{t('summon.title')}</span>
        <span className="flex items-center gap-1 shrink-0">
          {combo !== SUMMON_DEFAULT && !recording && <Btn size="sm" flat data-testid="summon-reset" onClick={() => apply(SUMMON_DEFAULT)}>{t('summon.reset')}</Btn>}
          {!!combo && !recording && <Btn size="sm" flat data-testid="summon-disable" onClick={() => apply('')}>{t('summon.disable')}</Btn>}
          {!combo && !recording && <Btn size="sm" flat data-testid="summon-enable" onClick={() => apply(SUMMON_DEFAULT)}>{t('summon.enable')}</Btn>}
          <Btn size="sm" flat data-testid="summon-combo" onClick={() => { setHint(''); setRecording(on => !on); }}
            className={`min-w-16 ${recording ? '!bg-accent-soft !text-accent' : '!text-ink ring-1 ring-line'}`}>
            {recording ? t('summon.recording') : combo ? formatSummon(combo) : t('summon.off')}
          </Btn>
        </span>
      </div>
      <p className="mt-1 text-xs text-mute">{t('summon.hint')}</p>
      {problem && <p className="mt-1 text-xs text-danger" role="alert" data-testid="summon-error">{t(`summon.${problem}`)}</p>}
    </div>
  );
}
