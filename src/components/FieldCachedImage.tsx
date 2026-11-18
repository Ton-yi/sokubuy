import { useEffect, useMemo, useRef, useState, type ImgHTMLAttributes } from 'react';
import { fetchFieldImageBlob, fieldExternalImageAge, fieldImageBytes, fieldImageResourceKey, fieldPrivateImageAge, openFieldImageBlob, type FieldImageResource } from '../lib/field-image-bytes.ts';
import { signFieldMediaPaths } from '../lib/field-media-cache.ts';

class DirectImageFallback extends Error {}

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'resource' | 'onError'> & {
  src: string; resource?: FieldImageResource; onError?: () => void;
};

/** Keep native img sizing, decoding, and error behavior while sharing the response body. */
export default function FieldCachedImage({ src, resource, onError, loading, ...attributes }: Props) {
  const cacheKey = resource && fieldImageResourceKey(resource, src);
  const { client, teamId, eventId, userId } = resource?.scope ?? {};
  const { bucket, path } = resource ?? {};
  const request = useMemo(() => {
    if (!client || !teamId || !eventId || !userId || !cacheKey) return;
    return { scope: { client, teamId, eventId, userId }, key: cacheKey, bucket, path, src };
  }, [client, teamId, eventId, userId, cacheKey, bucket, path, src]);
  const ref = useRef<HTMLImageElement>(null);
  const failure = useRef(onError);
  failure.current = onError;
  const [result, setResult] = useState<{ request: typeof request; url: string; direct?: string }>();
  const current = request && request === result?.request ? result : undefined;

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    let view: ReturnType<typeof openFieldImageBlob> | undefined;
    let observer: IntersectionObserver | undefined;
    const signal = controller.signal;
    async function load() {
      if (!request) return;
      const { scope, key, bucket, path, src } = request;
      let url = src;
      try {
        if (bucket && path) {
          // A new login/page needs a current storage grant even on a durable byte hit.
          const grants = await signFieldMediaPaths(scope, bucket, [path], signal);
          const granted = grants.get(path);
          if (!granted) throw new Error('当前账号无法查看图片。');
          url = granted;
        }
        signal.throwIfAborted();
      } catch {
        if (!signal.aborted) failure.current?.();
        return;
      }
      try {
        const blob = await fieldImageBytes(scope.client).read(scope, key, path ? fieldPrivateImageAge : fieldExternalImageAge,
          async active => {
            try { return await fetchFieldImageBlob(url, active, !path); }
            catch (error) { active.throwIfAborted(); throw new DirectImageFallback(String(error)); }
          });
        if (signal.aborted) return;
        view = openFieldImageBlob(blob);
        setResult({ request, url: view.url, direct: url });
      } catch (error) {
        // External servers can permit embedding without CORS, and large images are
        // streamed directly by the browser. Only use the URL authorized above.
        if (!signal.aborted) {
          if (error instanceof DirectImageFallback) setResult({ request, url });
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
  }, [request, loading]);

  return <img {...attributes} ref={ref} loading={loading} src={request ? current?.url : src}
    onError={() => {
      if (current?.direct && request) {
        void fieldImageBytes(request.scope.client).clear(request.scope, request.key);
        setResult({ request, url: current.direct });
      } else failure.current?.();
    }} />;
}
