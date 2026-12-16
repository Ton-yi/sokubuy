import type { CSSProperties, ReactNode } from 'react';
import { FolderPlus, Inbox, Layers, PencilLine, Trash2 } from 'lucide-react';
import type { UxLabFolder } from '../../lib/ux-lab-types.ts';
import { D1FolderIcon } from './D1FolderIcon.tsx';
import { useD1, type D1FolderSelection } from './d1-model.ts';
import { useUxLabI18n } from './i18n.ts';

export interface D1FolderTreeProps {
  selected: D1FolderSelection;
  onSelect: (selection: D1FolderSelection) => void;
  /** `hover`: desktop rail reveals actions on hover/focus. `always`: touch drawers. */
  actions?: 'hover' | 'always' | 'none';
  allCount: number;
  unfiledCount: number;
}

/** Hierarchical folder navigator shared by Scheme C's desktop rail and phone drawer. */
export function D1FolderTree({ selected, onSelect, actions = 'hover', allCount, unfiledCount }: D1FolderTreeProps) {
  const { tree, requestFolder } = useD1();
  const { t } = useUxLabI18n();

  const row = (
    key: string,
    selection: D1FolderSelection,
    icon: ReactNode,
    label: string,
    count: number,
    depth: number,
    folder?: UxLabFolder,
  ) => {
    const current = selected === selection;
    return (
      <li
        key={key}
        className="ux-tree-row"
        data-current={current ? 'true' : 'false'}
        style={{ '--depth': depth } as CSSProperties}
      >
        <button
          type="button"
          className="ux-tree-main"
          aria-current={current ? 'true' : undefined}
          onClick={() => onSelect(selection)}
        >
          {depth > 0 ? <span className="ux-tree-guide" aria-hidden="true" /> : null}
          {icon}
          <span className="ux-tree-name">{label}</span>
          <span className="ux-tree-count ux-num">{count}</span>
        </button>
        {folder && actions !== 'none' ? (
          <span className="ux-tree-actions">
            <button
              type="button"
              className="ux-btn ux-btn--ghost ux-btn--icon"
              aria-label={`${t('d1.folder.edit')} · ${folder.name}`}
              title={t('d1.folder.edit')}
              onClick={() => requestFolder({ mode: 'edit', folder })}
            >
              <PencilLine size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="ux-btn ux-btn--ghost ux-btn--icon ux-tree-danger"
              aria-label={`${t('d1.folder.delete')} · ${folder.name}`}
              title={t('d1.folder.delete')}
              onClick={() => requestFolder({ mode: 'delete', folder })}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </span>
        ) : null}
      </li>
    );
  };

  return (
    <nav className="ux-tree" data-actions={actions} aria-label={t('d1.folder.treeLabel')}>
      <ul>
        {row('__all__', null, <Layers size={16} aria-hidden="true" />, t('d1.folder.all'), allCount, 0)}
        {tree.map(node => row(
          node.folder.id,
          node.folder.id,
          <D1FolderIcon icon={node.folder.icon} tone={node.folder.colorTone} size={16} />,
          node.folder.name,
          node.count,
          node.depth,
          node.folder,
        ))}
        {row('__unfiled__', '__unfiled__', <Inbox size={16} aria-hidden="true" />, t('d1.folder.unfiled'), unfiledCount, 0)}
      </ul>
      <button
        type="button"
        className="ux-btn ux-btn--ghost ux-tree-new"
        onClick={() => requestFolder({ mode: 'create', parentId: null })}
      >
        <FolderPlus size={16} aria-hidden="true" />
        <span>{t('d1.folder.new')}</span>
      </button>
    </nav>
  );
}

export default D1FolderTree;
