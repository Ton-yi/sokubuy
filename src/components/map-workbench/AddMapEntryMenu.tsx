import { useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, Globe, Image as ImageIcon, Layers3, Pencil, Plus, Upload } from 'lucide-react';
import type { HallMapBackground } from '../../lib/cloud-map-drafts.ts';
import type { HallRow } from '../../lib/event-maps.ts';
import { useMapsMessages } from '../../i18n/maps.ts';
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from '../../ui/index.ts';
import './add-map-entry.css';

export type AddMapEntryMenuProps = {
  /** 'popover': triggered by [ ＋ 添加地图 ] button in main header; 'inline': embedded 3-choice onboarding card for empty hall state. */
  variant: 'popover' | 'inline';
  activityView: boolean;
  canEdit: boolean;
  canChooseFromLibrary?: boolean;
  disabled?: boolean;
  selectedHall?: HallRow;
  /** Optional existing backgrounds already stored in this hall (shown as 1-click thumbnails inside the Upload File choice). */
  hallBackgrounds?: readonly HallMapBackground[];
  loadingHallBackgrounds?: boolean;
  onEnsureHallBackgrounds?: () => void;
  onPickFromTeamLibrary?: () => void;
  onOpenMarketplace?: (initialSearch?: string) => void;
  onUploadMapFile?: (file: File) => void;
  onUploadBackgroundImage?: (file: File) => void;
  onSelectExistingBackground?: (bg: HallMapBackground) => void;
  onCreateBlank?: () => void;
};

const UPLOAD_ACCEPT = '.zip,.json,application/zip,application/json,image/png,image/jpeg,image/webp';
const MAP_FILE_TYPES: readonly string[] = ['application/zip', 'application/json'];
const IMAGE_FILE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];

function uploadKind(file: File): 'map' | 'image' | undefined {
  if (/\.(zip|json)$/i.test(file.name) || MAP_FILE_TYPES.includes(file.type)) return 'map';
  if (IMAGE_FILE_TYPES.includes(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name)) return 'image';
  return undefined;
}

/** Template cards are draggable too, so only react to drags that carry files. */
function carriesFiles(event: DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types).includes('Files');
}

function availableChoices(props: AddMapEntryMenuProps) {
  const { activityView, canEdit } = props;
  return {
    library: Boolean(activityView && props.canChooseFromLibrary && props.onPickFromTeamLibrary),
    market: Boolean(props.onOpenMarketplace),
    upload: Boolean(canEdit && (props.onUploadMapFile || props.onUploadBackgroundImage)),
    blank: Boolean(!activityView && canEdit && props.onCreateBlank),
  };
}

function ChoiceButton({ icon, title, description, badge, primary, disabled, onClick }: {
  icon: ReactNode;
  title: string;
  description: string;
  badge?: string;
  primary?: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="add-map-entry-choice" data-primary={primary || undefined} disabled={disabled} onClick={onClick}>
      <span className="add-map-entry-icon" aria-hidden="true">{icon}</span>
      <span className="add-map-entry-copy">
        <span className="add-map-entry-name">
          {title}
          {badge && <span className="add-map-entry-badge">{badge}</span>}
        </span>
        <span className="add-map-entry-desc">{description}</span>
      </span>
      <ChevronRight className="add-map-entry-arrow" size={16} aria-hidden="true" />
    </button>
  );
}

function UploadChoice({ disabled, backgrounds, loadingBackgrounds, onFile, onSelectBackground }: {
  disabled: boolean;
  backgrounds: readonly HallMapBackground[];
  loadingBackgrounds: boolean;
  /** Returns false when the file is not something this entry can import. */
  onFile: (file: File) => boolean;
  onSelectBackground?: (background: HallMapBackground) => void;
}) {
  const { t } = useMapsMessages();
  const fileInput = useRef<HTMLInputElement>(null);
  const backgroundsLabelId = useId();
  const [dragging, setDragging] = useState(false);
  const [rejected, setRejected] = useState(false);

  function take(file: File | undefined) {
    if (disabled || !file) return;
    setRejected(!onFile(file));
  }

  return (
    <div
      className="add-map-entry-upload"
      data-dragging={dragging || undefined}
      data-disabled={disabled || undefined}
      onDragOver={event => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
        if (!disabled) setDragging(true);
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={event => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        // The map column accepts dropped files as well (React events also bubble out of the popover
        // portal), so stop here or the same file would be imported twice.
        event.stopPropagation();
        setDragging(false);
        take(event.dataTransfer.files[0]);
      }}
    >
      <div className="add-map-entry-upload-head">
        <span className="add-map-entry-icon" aria-hidden="true"><Upload size={18} /></span>
        <span className="add-map-entry-copy">
          <span className="add-map-entry-name">{t('addMapUploadTitle')}</span>
          <span className="add-map-entry-desc">{t('addMapUploadDesc')}</span>
        </span>
      </div>
      <button type="button" className="add-map-entry-pick" disabled={disabled} onClick={() => fileInput.current?.click()}>
        <Upload size={15} aria-hidden="true" />
        <span>{t('addMapUploadPickBtn')}</span>
      </button>
      <input
        ref={fileInput}
        className="add-map-entry-file"
        type="file"
        hidden
        accept={UPLOAD_ACCEPT}
        disabled={disabled}
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          // Clear the value so choosing the same file again still fires a change event.
          event.currentTarget.value = '';
          take(file);
        }}
      />
      {rejected && (
        <p className="add-map-entry-alert" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{t('hallGlobalDropInvalid')}</span>
        </p>
      )}
      {onSelectBackground && backgrounds.length > 0 && (
        <div className="add-map-entry-bgs">
          <p id={backgroundsLabelId} className="add-map-entry-note">{t('addMapUploadExistingBgs')}</p>
          <ul className="add-map-entry-strip" aria-labelledby={backgroundsLabelId}>
            {backgrounds.map(background => (
              <li key={background.imageHash}>
                <button
                  type="button"
                  className="add-map-entry-thumb"
                  disabled={disabled}
                  title={background.background.name}
                  aria-label={t('bgLibCreateCardAria', { name: background.background.name })}
                  onClick={() => onSelectBackground(background)}
                >
                  <span className="add-map-entry-thumb-image">
                    {background.previewUrl
                      ? <img src={background.previewUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
                      : <ImageIcon size={18} aria-hidden="true" />}
                  </span>
                  <span className="add-map-entry-thumb-name">{background.background.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {onSelectBackground && loadingBackgrounds && backgrounds.length === 0 && (
        <p className="add-map-entry-note" role="status">{t('addMapUploadLoadingBgs')}</p>
      )}
    </div>
  );
}

/** Single entry for adding a map to a hall: team library, marketplace, file upload, or a blank canvas. */
export default function AddMapEntryMenu(props: AddMapEntryMenuProps) {
  const {
    variant, canEdit, disabled = false, selectedHall, hallBackgrounds = [], loadingHallBackgrounds = false,
    onEnsureHallBackgrounds, onPickFromTeamLibrary, onOpenMarketplace, onUploadMapFile, onUploadBackgroundImage,
    onSelectExistingBackground, onCreateBlank,
  } = props;
  const { t } = useMapsMessages();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const selectedHallId = selectedHall?.id;

  useEffect(() => {
    if (variant === 'inline' && selectedHallId && canEdit) onEnsureHallBackgrounds?.();
    // Reload per hall only: callers may pass a new callback on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variant, selectedHallId, canEdit]);

  const choices = availableChoices(props);
  if (!choices.library && !choices.market && !choices.upload && !choices.blank) return null;

  function choose(action: () => void) {
    setOpen(false);
    action();
  }

  function acceptFile(file: File): boolean {
    const kind = uploadKind(file);
    const handler = kind === 'map' ? onUploadMapFile : kind === 'image' ? onUploadBackgroundImage : undefined;
    if (!handler) return false;
    choose(() => handler(file));
    return true;
  }

  const body = (
    <>
      <div className="add-map-entry-choices">
        {choices.library && (
          <ChoiceButton
            primary
            icon={<Layers3 size={18} />}
            title={t('addMapFromLibraryTitle')}
            description={t('addMapFromLibraryDesc')}
            disabled={disabled}
            onClick={() => choose(() => onPickFromTeamLibrary?.())}
          />
        )}
        {choices.market && (
          <ChoiceButton
            icon={<Globe size={18} />}
            title={t('addMapFromMarketTitle')}
            badge={t('addMapFromMarketBadge')}
            description={t('addMapFromMarketDesc')}
            disabled={disabled}
            onClick={() => choose(() => onOpenMarketplace?.(selectedHall?.name))}
          />
        )}
        {choices.upload && (
          <UploadChoice
            disabled={disabled}
            backgrounds={hallBackgrounds}
            loadingBackgrounds={loadingHallBackgrounds}
            onFile={acceptFile}
            onSelectBackground={onSelectExistingBackground
              ? background => choose(() => onSelectExistingBackground(background))
              : undefined}
          />
        )}
      </div>
      {choices.blank && (
        <div className="add-map-entry-footer">
          <button type="button" className="add-map-entry-blank" disabled={disabled} onClick={() => choose(() => onCreateBlank?.())}>
            <Pencil size={13} aria-hidden="true" />
            <span>{t('addMapBlankLink')}</span>
          </button>
        </div>
      )}
    </>
  );

  if (variant === 'inline') {
    return (
      <section className="add-map-entry" data-variant="inline" aria-labelledby={titleId}>
        <header className="add-map-entry-head">
          <h4 id={titleId} className="add-map-entry-title">{t('addMapPanelTitle')}</h4>
          <p className="add-map-entry-subtitle">{t('addMapPanelSubtitle')}</p>
        </header>
        {body}
      </section>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={next => {
        setOpen(next);
        if (next) onEnsureHallBackgrounds?.();
      }}
    >
      <PopoverTrigger
        type="button"
        className="map-management-button is-primary add-map-entry-trigger"
        disabled={disabled}
        aria-label={t('addMapBtnAria')}
      >
        <Plus size={15} aria-hidden="true" />
        <span>{t('addMapBtn')}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} scene="crisp" className="add-map-entry-popover">
        <div
          className="add-map-entry"
          data-variant="popover"
          onDragEnter={event => event.stopPropagation()}
          onDragOver={event => event.stopPropagation()}
          onDragLeave={event => event.stopPropagation()}
          onDrop={event => event.stopPropagation()}
        >
          <header className="add-map-entry-head">
            <PopoverTitle className="add-map-entry-title">{t('addMapPanelTitle')}</PopoverTitle>
            <PopoverDescription className="add-map-entry-subtitle">{t('addMapPanelSubtitle')}</PopoverDescription>
          </header>
          {body}
        </div>
      </PopoverContent>
    </Popover>
  );
}
