import { APPEARANCE_MODE_META, APPEARANCE_SCENE_META, APPEARANCE_THEME_META } from '../../lib/appearance.ts';
import type { useAppearance } from '../../lib/use-appearance.ts';
import { AppearanceSwitcher } from '../../ui/index.ts';
import InstallApp from '../InstallApp.tsx';

/** Personal scope → "外观与本机偏好". Everything here is stored in this browser only. */
export default function AppearancePreferencesView({ appearance }: { appearance: ReturnType<typeof useAppearance> }) {
  return (
    <div className="ws-appearance-view">
      <header className="ws-section-header">
        <div>
          <h1>外观与本机偏好</h1>
          <p>动态 OKLCH 主题色与浅／深色彩模式保存在当前浏览器，不会写入云端数据库或影响手机现场端。</p>
        </div>
      </header>
      <div className="ws-appearance-page">
        <AppearanceSwitcher variant="panel" scene="crisp" />
        <section
          data-ui-root=""
          data-ui-scene="crisp"
          className="ui-card flex flex-col gap-3.5 p-5 text-ink"
          aria-label="双场景视觉预设与设备选项"
        >
          <div>
            <h2 className="text-base font-semibold tracking-tight text-ink">当前状态与双场景预设</h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-muted">
              同一套 OKLCH 动态主题会自动适配桌面管理与手机现场两种交互密度。
            </p>
          </div>
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2 rounded-ui-sm border border-hairline bg-surface-low px-3 py-2 text-xs">
              <span className="text-ink-muted">当前主题色</span>
              <strong className="font-semibold text-ink">
                {APPEARANCE_THEME_META[appearance.theme].label} · {APPEARANCE_THEME_META[appearance.theme].note}
              </strong>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-ui-sm border border-hairline bg-surface-low px-3 py-2 text-xs">
              <span className="text-ink-muted">色彩模式</span>
              <strong className="font-semibold text-ink">
                {APPEARANCE_MODE_META[appearance.mode].label}（当前：{appearance.resolvedMode === 'dark' ? '深色' : '浅色'}）
              </strong>
            </div>
          </div>
          <div className="grid gap-2.5">
            <div className="rounded-ui-md border border-subtle bg-surface-low p-3">
              <div className="flex items-center justify-between gap-2">
                <strong className="text-xs font-semibold text-ink">桌面／管理工作区</strong>
                <span className="rounded-ui-pill bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-soft-fg">
                  风格 {APPEARANCE_SCENE_META.crisp.code} · {APPEARANCE_SCENE_META.crisp.label}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-ink-muted">
                1px 精密细框、毛玻璃导航栏与清晰的多日全局对照视野。
              </p>
            </div>
            <div className="rounded-ui-md border border-subtle bg-surface-low p-3">
              <div className="flex items-center justify-between gap-2">
                <strong className="text-xs font-semibold text-ink">手机现场端（#field）</strong>
                <span className="rounded-ui-pill bg-surface-high px-2 py-0.5 text-[11px] font-medium text-ink-secondary">
                  风格 {APPEARANCE_SCENE_META.expressive.code} · {APPEARANCE_SCENE_META.expressive.label}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-ink-muted">
                大圆角色块与高容错单手触控，保留原有手势与三档详情抽屉骨架。
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-hairline pt-3">
            <a className="text-xs font-medium text-accent hover:underline" href="#fixture">订单图片演练</a>
            <a className="text-xs font-medium text-accent hover:underline" href="#import">需求导入演练</a>
          </div>
        </section>
        <section className="panel col-span-full" aria-label="安装应用到设备">
          <InstallApp />
        </section>
      </div>
    </div>
  );
}
