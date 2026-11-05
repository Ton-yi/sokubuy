import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export default function InstallApp() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [installed, setInstalled] = useState(() => window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true);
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
      <Download size={16} />安装到主屏幕
    </button>
    {instructions && <div className="install-instructions">
      <p><strong>iPhone</strong> 用 Safari 打开，点「分享」→「添加到主屏幕」。若看到「作为网页 App 打开」，将它打开。</p>
      <p><strong>Android</strong> 用 Chrome 打开，从菜单选「安装应用」或「添加到主屏幕」。</p>
      <p>安装后，从主屏幕的 StallRun 图标启动。</p>
    </div>}
  </div>;
}
