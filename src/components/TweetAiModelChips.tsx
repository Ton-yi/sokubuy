import { useRef, type KeyboardEvent, type ReactElement } from 'react';
import { Eye, EyeOff, Sparkles } from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import type { TweetAiModelId, TweetAiModelOption } from '../lib/tweet-ai-autofill.ts';
import './tweet-ai-autofill.css';

export type TweetAiModelChipsProps = {
  models: readonly TweetAiModelOption[];
  selectedModelId: TweetAiModelId | null;
  onSelectModel: (modelId: TweetAiModelId) => void;
  includeVision?: boolean;
  allowVision?: boolean;
  onIncludeVisionChange?: (include: boolean) => void;
  disabled?: boolean;
  scene?: AppearanceScene;
  compact?: boolean;
};

export function TweetAiModelChips({
  models,
  selectedModelId,
  onSelectModel,
  includeVision = true,
  allowVision = true,
  onIncludeVisionChange,
  disabled = false,
  scene,
  compact = false,
}: TweetAiModelChipsProps): ReactElement | null {
  const chipRefs = useRef<Array<HTMLButtonElement | null>>([]);

  if (models.length === 0) return null;

  const activeModel = models.find(model => model.id === selectedModelId) ?? models[0];
  const visionSupported = allowVision && activeModel.supportsVision;
  const showVisionControl = onIncludeVisionChange !== undefined || !visionSupported;

  const handleChipKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || models.length <= 1) return;
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % models.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + models.length) % models.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = models.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const target = models[nextIndex];
    onSelectModel(target.id);
    chipRefs.current[nextIndex]?.focus();
  };

  return (
    <div
      className="tweet-ai-model-bar"
      data-ui-root=""
      data-ui-scene={scene}
      data-compact={compact ? '' : undefined}
    >
      {models.length > 1 ? (
        <div
          className="tweet-ai-model-chips"
          role="group"
          aria-label="选择 AI 解析模型"
        >
          {models.map((model, index) => {
            const selected = model.id === activeModel.id;
            return (
              <button
                key={model.id}
                ref={el => { chipRefs.current[index] = el; }}
                type="button"
                className="tweet-ai-chip"
                aria-pressed={selected}
                data-selected={selected ? '' : undefined}
                disabled={disabled}
                onClick={() => onSelectModel(model.id)}
                onKeyDown={event => handleChipKeyDown(index, event)}
              >
                <span className="tweet-ai-chip-dot" aria-hidden="true" />
                <span>{model.label}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <span
          className="tweet-ai-model-locked"
          title={`当前自动使用 ${activeModel.label}`}
        >
          <Sparkles size={13} aria-hidden="true" />
          <span>{activeModel.label}</span>
        </span>
      )}

      {showVisionControl && (
        visionSupported && onIncludeVisionChange ? (
          <label
            className="tweet-ai-vision-toggle"
            data-checked={includeVision ? '' : undefined}
            data-disabled={disabled ? '' : undefined}
          >
            <input
              type="checkbox"
              checked={includeVision}
              disabled={disabled}
              onChange={event => onIncludeVisionChange(event.currentTarget.checked)}
            />
            <Eye size={13} aria-hidden="true" />
            <span>连同品书图识别</span>
          </label>
        ) : !visionSupported ? (
          <span
            className="tweet-ai-vision-disabled"
            title={allowVision === false ? '当前规则未开放图片视觉识别' : '当前所选模型仅支持文字识别'}
          >
            <EyeOff size={13} aria-hidden="true" />
            <span>仅文字识别</span>
          </span>
        ) : null
      )}
    </div>
  );
}

export default TweetAiModelChips;
