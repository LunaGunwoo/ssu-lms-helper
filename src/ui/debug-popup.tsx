import { useEffect, useRef, useState } from 'react';
import { setDebugSetting, watchDebugSetting } from '../debug-settings';
import { setCourseTitleDestination, watchCourseTitleDestination, type CourseTitleDestination } from '../course-title-setting';

function CourseTitleOption() {
  const [destination, setDestination] = useState<CourseTitleDestination>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void watchCourseTitleDestination(controller.signal, setDestination).catch(() => {
      if (!controller.signal.aborted) setError('과목 제목 이동 설정을 불러오지 못했습니다.');
    });
    return () => controller.abort();
  }, []);
  const save = async (value: CourseTitleDestination) => {
    setSaving(true);
    setError('');
    try {
      await setCourseTitleDestination(value);
    } catch {
      setError('과목 제목 이동 설정을 저장하지 못했습니다. 다시 시도해 주세요.');
    } finally {
      setSaving(false);
    }
  };
  return <>
    <label className="debug-option course-title-option">
      <span>과목 제목 이동</span>
      <select
        value={destination ?? 'home'}
        disabled={destination === undefined || saving}
        onChange={event => void save(event.currentTarget.value === 'weekly' ? 'weekly' : 'home')}
      >
        <option value="home">과목 홈</option>
        <option value="weekly">주차학습</option>
      </select>
    </label>
    {error && <p role="alert">{error}</p>}
  </>;
}

export function DebugPopup() {
  const [enabled, setEnabled] = useState(false);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const lifecycle = useRef<AbortController | null>(null);
  const savingRef = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    void watchDebugSetting(controller.signal, value => { setEnabled(value); setReady(true); }).catch(() => {
      if (!controller.signal.aborted) setError('설정을 불러오지 못했습니다. 팝업을 다시 열어 주세요.');
    });
    return () => controller.abort();
  }, []);
  const toggle = async (value: boolean) => {
    if (!ready || savingRef.current) return;
    savingRef.current = true;
    setSaving(true); setError('');
    try {
      await setDebugSetting(value);
      if (!lifecycle.current?.signal.aborted) setEnabled(value);
    } catch {
      if (!lifecycle.current?.signal.aborted) setError('설정을 저장하지 못했습니다. 다시 시도해 주세요.');
    } finally {
      savingRef.current = false;
      if (!lifecycle.current?.signal.aborted) setSaving(false);
    }
  };
  return <div className="lms-setting-options">
    <label className="debug-option"><span>디버그 모드</span><input type="checkbox" role="switch" checked={enabled} disabled={!ready || saving} onChange={event => void toggle(event.target.checked)} /></label>
    <p>상세 로그와 표는 LMS에서 새로고침 후 확인하세요.</p>
    {error && <p role="alert">{error}</p>}
    <CourseTitleOption />
  </div>;
}
