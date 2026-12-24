import { useEffect, useId, useRef, useState } from 'react';
import { Play, Square, VolumeX } from 'lucide-react';
import { SUPPORTED_LOCALES, useLocale, type SupportedLocale } from '../../i18n/index.ts';
import { PROMO_CHAPTERS, PROMO_VIDEOS, type PromoChapter, type PromoChapterId } from './c109-maps-catalog.ts';
import { resolvePromoCopy } from './promo-i18n.ts';

/** Position carried across a source change, applied once the new file reports its metadata. */
type Resume = { readonly time: number; readonly playing: boolean };

/** Seeks can land a few frames early, so a chapter counts as reached slightly before its start. */
const SEEK_TOLERANCE_SEC = 0.25;

function chapterAt(time: number): PromoChapterId {
  let current: PromoChapterId = PROMO_CHAPTERS[0].id;
  for (const chapter of PROMO_CHAPTERS) {
    if (time + SEEK_TOLERANCE_SEC >= chapter.startSec) current = chapter.id;
  }
  return current;
}

/**
 * Section A: the promo film with language tracks and chapter jumps.
 * `.promo-theater-play` must stay a centred button, never a full cover, so the native
 * controls below it remain reachable.
 */
export default function PromoVideoTheater() {
  const { locale } = useLocale();
  const copy = resolvePromoCopy(locale).theater;
  const titleId = useId();
  const videoRef = useRef<HTMLVideoElement>(null);
  const resumeRef = useRef<Resume | null>(null);
  const [trackLocale, setTrackLocale] = useState<SupportedLocale>(locale);
  const [activeAct, setActiveAct] = useState<PromoChapterId>(PROMO_CHAPTERS[0].id);
  /** Paused on the first frame, which is when the large play button shows. */
  const [atStart, setAtStart] = useState(true);
  const [previewing, setPreviewing] = useState(false);
  const [failed, setFailed] = useState(false);
  const track = PROMO_VIDEOS[trackLocale];

  function switchTrack(next: SupportedLocale) {
    if (next === trackLocale) return;
    const video = videoRef.current;
    // Keep the first saved position when tracks are switched again before metadata arrives.
    if (video && !resumeRef.current && (video.currentTime > 0 || !video.paused)) {
      resumeRef.current = { time: video.currentTime, playing: !video.paused && !video.ended };
    }
    setFailed(false);
    setTrackLocale(next);
  }

  // The site language always wins when it changes; the pills only override it until then.
  useEffect(() => {
    switchTrack(locale);
  }, [locale]);

  function playVideo(): Promise<boolean> {
    const video = videoRef.current;
    if (!video) return Promise.resolve(false);
    const pending = video.play();
    if (!pending) return Promise.resolve(true);
    return pending.then(() => true, () => false);
  }

  function syncState() {
    const video = videoRef.current;
    // While a source change is pending the element reports 0:00, which is not where the viewer is.
    if (!video || resumeRef.current) return;
    setAtStart(video.paused && video.currentTime === 0);
    setActiveAct(chapterAt(video.currentTime));
  }

  function handleMetadata() {
    const video = videoRef.current;
    const resume = resumeRef.current;
    resumeRef.current = null;
    setFailed(false);
    if (video && resume) {
      video.currentTime = resume.time;
      if (resume.playing) playVideo();
    }
    syncState();
  }

  function startFromOverlay() {
    const video = videoRef.current;
    if (!video) return;
    if (failed) {
      setFailed(false);
      video.load();
    }
    playVideo();
  }

  /** Gives the sound back, so the next normal playback is not silent. */
  function endPreview() {
    if (!previewing) return;
    if (videoRef.current) videoRef.current.muted = false;
    setPreviewing(false);
  }

  function togglePreview() {
    const video = videoRef.current;
    if (!video) return;
    if (previewing) {
      video.pause();
      endPreview();
      return;
    }
    if (failed) {
      setFailed(false);
      video.load();
    }
    video.muted = true;
    setPreviewing(true);
    void playVideo().then(started => {
      if (!started && videoRef.current === video) {
        video.muted = false;
        setPreviewing(false);
      }
    });
  }

  function jumpTo(chapter: PromoChapter) {
    const video = videoRef.current;
    if (!video) return;
    if (failed) {
      setFailed(false);
      video.load();
    }
    // Some browsers drop a seek made before metadata arrives, so it is repeated on load.
    resumeRef.current = video.readyState === 0 ? { time: chapter.startSec, playing: true } : null;
    if (video.readyState > 0) video.currentTime = chapter.startSec;
    setActiveAct(chapter.id);
    setAtStart(false);
    void playVideo();
  }

  return (
    <section className="promo-section promo-theater" id="promo-theater" aria-labelledby={titleId}>
      <header className="promo-section-head">
        <p className="promo-eyebrow">{copy.eyebrow}</p>
        <h2 id={titleId}>{copy.title}</h2>
        <p className="promo-section-lead">{copy.description}</p>
      </header>

      <div className="promo-theater-bar">
        <div className="promo-tracks" role="group" aria-label={copy.tracksAria}>
          {SUPPORTED_LOCALES.map(option => (
            <button key={option} type="button" className="promo-track" lang={option}
              aria-pressed={option === trackLocale} onClick={() => switchTrack(option)}>
              {PROMO_VIDEOS[option].label}
            </button>
          ))}
        </div>
        <button type="button" className="promo-preview-toggle" data-active={previewing || undefined} onClick={togglePreview}>
          {previewing ? <Square size={15} aria-hidden="true" /> : <VolumeX size={15} aria-hidden="true" />}
          {previewing ? copy.previewStop : copy.previewStart}
        </button>
      </div>

      <div className="promo-theater-frame" data-playing={!atStart || undefined} data-failed={failed || undefined}>
        <video
          ref={videoRef}
          className="promo-theater-video"
          style={{ aspectRatio: '16 / 9' }}
          controls
          playsInline
          preload="metadata"
          poster={track.poster}
          src={track.src}
          aria-label={`${copy.videoAria} (${track.label})`}
          onLoadedMetadata={handleMetadata}
          onPlay={syncState}
          onPause={syncState}
          onSeeked={syncState}
          onTimeUpdate={syncState}
          onEnded={endPreview}
          onVolumeChange={event => {
            // Unmuting from the native controls turns the preview into normal playback.
            if (!event.currentTarget.muted) setPreviewing(false);
          }}
          onError={() => {
            resumeRef.current = null;
            setFailed(true);
            endPreview();
          }}
        />
        {(atStart || failed) && (
          <button type="button" className="promo-theater-play" aria-label={copy.play} onClick={startFromOverlay}>
            <Play size={30} aria-hidden="true" />
          </button>
        )}
      </div>
      <p className="promo-theater-error" role="status">{failed ? copy.loadError : ''}</p>

      <ol className="promo-chapters" aria-label={copy.chaptersAria}>
        {PROMO_CHAPTERS.map(chapter => {
          const { title, detail } = copy.chapters[chapter.id];
          const active = chapter.id === activeAct;
          return (
            <li key={chapter.id}>
              <button type="button" className="promo-chapter" data-active={active || undefined}
                aria-current={active ? 'true' : undefined} onClick={() => jumpTo(chapter)}>
                <time className="promo-chapter-time" dateTime={`PT${chapter.startSec}S`}>{chapter.timeLabel}</time>
                <strong>{title}</strong>
                <span>{detail}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
