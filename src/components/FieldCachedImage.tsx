import { useEffect, useMemo, useRef, useState, type ImgHTMLAttributes } from 'react';
import { fetchFieldImageBlob, fieldExternalImageAge, fieldImageBytes, fieldImageResourceKey, fieldPrivateImageAge, openFieldImageBlob, type FieldImageResource } from '../lib/field-image-bytes.ts';
import { FIELD_MEDIA_LOCAL_URL_PREFIX } from '../lib/field-image-gallery.ts';
import { signFieldMediaPaths } from '../lib/field-media-cache.ts';

class DirectImageFallback extends Error {}

function isLocalPlaceholderUrl(url?: string): boolean {
  return Boolean(url && url.startsWith(FIELD_MEDIA_LOCAL_URL_PREFIX));
}

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'resource' | 'onError'> & {
  src?: string; resource?: FieldImageResource; onError?: () => void;
};

/** Keep native img sizing, decoding, and error behavior while sharing the response body. */
export default function FieldCachedImage({ src, resource, onError, loading, ...attributes }: Props) {
  const safeSrc = isLocalPlaceholderUrl(src) ? undefined : src;
  const cacheKey = resource && fieldImageResourceKey(resource, safeSrc);
  const { client, teamId, eventId, userId } = resource?.scope ?? {};
  const { bucket, path } = resource ?? {};
  const request = useMemo(() => {
    if (!client || !teamId || !eventId || !userId || !cacheKey) return;
    return { scope: { client, teamId, eventId, userId }, key: cacheKey, bucket, path, src: safeSrc, token: src };
  }, [client, teamId, eventId, userId, cacheKey, bucket, path, safeSrc, src]);
  const ref = useRef<HTMLImageElement>(null);
  const failure = useRef(onError);
  failure.current = onError;
  const [result, setResult] = useState<{ request: typeof request; url: string; direct?: string; fromCache?: boolean }>();
  const [recovery, setRecovery] = useState<{ request: typeof request; count: number }>();
  const recoverCount = recovery && recovery.request === request ? recovery.count : 0;
  const current = request && request === result?.request ? result : undefined;

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    let view: ReturnType<typeof openFieldImageBlob> | undefined;
    let observer: IntersectionObserver | undefined;
    const signal = controller.signal;
    async function load() {
      if (!request) return;
      const { scope, key, bucket, path, src: fallbackSrc } = request;
      let directUrl = bucket && path ? undefined : fallbackSrc;
      try {
        const blob = await fieldImageBytes(scope.client).read(
          scope,
          key,
          path ? fieldPrivateImageAge : fieldExternalImageAge,
          async active => {
            let downloadUrl = directUrl;
            if (bucket && path) {
              const grants = await signFieldMediaPaths(scope, bucket, [path], active);
              const granted = grants.get(path);
              if (!granted) throw new Error('当前账号无法查看图片。');
              downloadUrl = granted;
              directUrl = granted;
            }
            if (!downloadUrl) throw new Error('图片地址不可用。');
            active.throwIfAborted();
            try { return await fetchFieldImageBlob(downloadUrl, active, !path); }
            catch (error) { active.throwIfAborted(); throw new DirectImageFallback(String(error)); }
          },
        );
        if (signal.aborted) return;
        view = openFieldImageBlob(blob);
        setResult({ request, url: view.url, direct: directUrl, fromCache: true });
      } catch (error) {
        // External servers can permit embedding without CORS, and large images are
        // streamed directly by the browser. Only use an authorized URL.
        if (!signal.aborted) {
          if (error instanceof DirectImageFallback && directUrl) setResult({ request, url: directUrl, fromCache: false });
          else failure.current?.();
        }
      }
    }
    if (loading === 'lazy' && ref.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) { observer?.disconnect(); void load(); }
      }, { rootMargin: '160px' });
      observer.observe(ref.current);
    } else void load();
    return () => { controller.abort(); observer?.disconnect(); view?.release(); };
  }, [request, loading, recoverCount]);

  return <img {...attributes} ref={ref} loading={loading} src={request ? current?.url : safeSrc}
    onError={() => {
      if (current?.fromCache && request && recoverCount === 0) {
        const activeRequest = request;
        if (current.direct) {
          void fieldImageBytes(activeRequest.scope.client).clear(activeRequest.scope, activeRequest.key);
          setResult({ request: activeRequest, url: current.direct, fromCache: false });
        } else {
          void fieldImageBytes(activeRequest.scope.client).clear(activeRequest.scope, activeRequest.key).finally(() => {
            setRecovery({ request: activeRequest, count: 1 });
          });
        }
      } else failure.current?.();
    }} />;
}
