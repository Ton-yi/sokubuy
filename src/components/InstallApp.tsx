import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { useLoginMessages } from '../i18n/login.ts';

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export default function InstallApp() {
  const { t } = useLoginMessages();
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [installed, setInstalled] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? (window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true)
    : false);
  const [instructions, setInstructions] = useState(false);

  useEffect(() => {
    function ready(event: Event) {
      event.preventDefault();
      setPrompt(event as InstallPrompt);
    }
    function complete() { setInstalled(true); setPrompt(null); }
    window.addEventListener('beforeinstallprompt', ready);
    window.addEventListener('appinstalled', complete);
    return () => {
      window.removeEventListener('beforeinstallprompt', ready);
      window.removeEventListener('appinstalled', complete);
    };
  }, []);

  async function install() {
    if (!prompt) { setInstructions(value => !value); return; }
    setPrompt(null);
    try {
      await prompt.prompt();
      if ((await prompt.userChoice).outcome === 'accepted') setInstalled(true);
    } catch { setInstructions(true); }
  }

  if (installed) return null;
  return <div className="install-app">
    <button type="button" className="text-button" aria-expanded={instructions} onClick={() => void install()}>
      <Download size={16} />{t('installTrigger')}
    </button>
    {instructions && <div className="install-instructions">
      <p><strong>iPhone</strong> {t('installIphone')}</p>
      <p><strong>Android</strong> {t('installAndroid')}</p>
      <p>{t('installAfter')}</p>
    </div>}
  </div>;
}
