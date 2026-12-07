import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js';
import { Select, createListCollection } from '@ark-ui/solid';
import { Portal } from 'solid-js/web';
import { useI18n } from '../i18n';
import type { GroupExclusiveConflict, GroupExclusiveResolution } from '../types';
import type { GroupStoreState } from '../services/GroupStore';
import { createBackdropClose } from '../hooks/useBackdropClose';
import { useToast } from './ToastContext';
import styles from './GroupExclusiveConflictModal.module.css';

type GroupExclusiveConflictModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groupStore: Pick<
    GroupStoreState,
    | 'groupExclusiveConflicts'
    | 'groupExclusiveBusy'
    | 'resolveAndEnableGroupExclusiveDevices'
  > & Partial<Pick<GroupStoreState, 'groups'>>;
};

type ConflictFilterMode = 'all' | 'unresolved' | 'missing';

// 空字符串表示“移出所有分组”，undefined 表示尚未做决定
type DraftDecisionMap = Record<string, string | undefined>;

const REMOVE_ALL_SENTINEL = '';

export default function GroupExclusiveConflictModal(props: GroupExclusiveConflictModalProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [decisions, setDecisions] = createSignal<DraftDecisionMap>({});
  const [searchQuery, setSearchQuery] = createSignal('');
  const [filterMode, setFilterMode] = createSignal<ConflictFilterMode>('all');
  const [priorityPanelOpen, setPriorityPanelOpen] = createSignal(false);
  const [priorityOrder, setPriorityOrder] = createSignal<string[]>([]);
  const [priorityOnlyPending, setPriorityOnlyPending] = createSignal(false);
  const [draggingPriorityId, setDraggingPriorityId] = createSignal('');
  const [dragOverPriorityId, setDragOverPriorityId] = createSignal('');

  const conflicts = () => props.groupStore.groupExclusiveConflicts();
  const busy = () => props.groupStore.groupExclusiveBusy();

  const missingCount = createMemo(() => conflicts().filter(item => item.missing).length);

  const duplicateGroupNames = createMemo(() => {
    const nameToIds = new Map<string, Set<string>>();
    for (const conflict of conflicts()) {
      for (const grp of conflict.groups) {
        const key = (grp.groupName || grp.groupId).trim();
        let ids = nameToIds.get(key);
        if (!ids) {
          ids = new Set<string>();
          nameToIds.set(key, ids);
        }
        ids.add(grp.groupId);
      }
    }
    const duplicated = new Set<string>();
    for (const [name, ids] of nameToIds.entries()) {
      if (ids.size > 1) duplicated.add(name);
    }
    return duplicated;
  });

  const formatGroupDisplayName = (groupId: string, groupName: string) => {
    const base = (groupName || groupId).trim() || groupId;
    if (!duplicateGroupNames().has(base)) return base;
    const suffix = groupId.length > 6 ? groupId.slice(-6) : groupId;
    return `${base} (${suffix})`;
  };

  // 所有参与冲突的分组（优先按当前全局分组列表顺序排列，确保与左侧列表一致）
  const participatingGroups = createMemo(() => {
    const counts = new Map<string, number>();
    const names = new Map<string, string>();
    const fallbackOrder: string[] = [];
    for (const conflict of conflicts()) {
      for (const grp of conflict.groups) {
        counts.set(grp.groupId, (counts.get(grp.groupId) || 0) + 1);
        if (!names.has(grp.groupId)) {
          names.set(grp.groupId, grp.groupName);
          fallbackOrder.push(grp.groupId);
        }
      }
    }
    const orderedIds: string[] = [];
    const placed = new Set<string>();
    const storeGroups = props.groupStore.groups?.() || [];
    for (const grp of storeGroups) {
      if (names.has(grp.id) && !placed.has(grp.id)) {
        placed.add(grp.id);
        orderedIds.push(grp.id);
      }
    }
    for (const gid of fallbackOrder) {
      if (!placed.has(gid)) {
        placed.add(gid);
        orderedIds.push(gid);
      }
    }
    return orderedIds.map(groupId => ({
      groupId,
      groupName: names.get(groupId) || groupId,
      count: counts.get(groupId) || 0,
    }));
  });

  const participatingGroupMap = createMemo(() => {
    const map = new Map<string, { groupId: string; groupName: string; count: number }>();
    for (const item of participatingGroups()) {
      map.set(item.groupId, item);
    }
    return map;
  });

  const defaultPriorityOrder = createMemo(() => participatingGroups().map(item => item.groupId));

  // 弹窗打开或后端返回刷新后的冲突列表时，保留仍然合法的草稿选择与自定义优先级顺序。
  createEffect(on(
    () => [props.open, conflicts()] as const,
    ([isOpen, list], prev) => {
      if (!isOpen) return;
      const wasOpen = prev?.[0] ?? false;
      const defaultOrder = defaultPriorityOrder();
      if (!wasOpen) {
        setDecisions({});
        setSearchQuery('');
        setFilterMode('all');
        setPriorityPanelOpen(false);
        setPriorityOrder(defaultOrder);
        setPriorityOnlyPending(false);
        setDraggingPriorityId('');
        setDragOverPriorityId('');
        return;
      }
      setDecisions(current => {
        const next: DraftDecisionMap = {};
        for (const conflict of list) {
          const existing = current[conflict.deviceId];
          if (existing === undefined) continue;
          if (existing === REMOVE_ALL_SENTINEL || conflict.groups.some(g => g.groupId === existing)) {
            next[conflict.deviceId] = existing;
          }
        }
        return next;
      });
      setPriorityOrder(current => {
        const validSet = new Set(defaultOrder);
        const retained = current.filter(id => validSet.has(id));
        const retainedSet = new Set(retained);
        const appended = defaultOrder.filter(id => !retainedSet.has(id));
        return [...retained, ...appended];
      });
    },
  ));

  const resolvedCount = createMemo(() => {
    const map = decisions();
    let count = 0;
    for (const conflict of conflicts()) {
      if (map[conflict.deviceId] !== undefined) count++;
    }
    return count;
  });

  const totalCount = () => conflicts().length;
  const unresolvedCount = () => Math.max(0, totalCount() - resolvedCount());
  const allResolved = () => totalCount() > 0 && resolvedCount() === totalCount();

  const totalRemovalCount = createMemo(() => {
    const map = decisions();
    let removals = 0;
    for (const conflict of conflicts()) {
      const choice = map[conflict.deviceId];
      if (choice === undefined) continue;
      if (choice === REMOVE_ALL_SENTINEL) {
        removals += conflict.groups.length;
      } else {
        removals += Math.max(0, conflict.groups.length - 1);
      }
    }
    return removals;
  });

  const progressPercent = createMemo(() => {
    const total = totalCount();
    if (total <= 0) return 100;
    return Math.round((resolvedCount() * 100) / total);
  });

  const filteredConflicts = createMemo(() => {
    const query = searchQuery().trim().toLowerCase();
    const mode = filterMode();
    const map = decisions();
    return conflicts().filter(conflict => {
      if (mode === 'unresolved' && map[conflict.deviceId] !== undefined) return false;
      if (mode === 'missing' && !conflict.missing) return false;
      if (!query) return true;
      if (conflict.deviceId.toLowerCase().includes(query)) return true;
      if (conflict.deviceName?.toLowerCase().includes(query)) return true;
      if (conflict.ip?.toLowerCase().includes(query)) return true;
      return conflict.groups.some(
        grp => grp.groupName.toLowerCase().includes(query) || grp.groupId.toLowerCase().includes(query),
      );
    });
  });

  const filterOptions = createMemo<ConflictFilterMode[]>(() => {
    const items: ConflictFilterMode[] = ['all', 'unresolved'];
    if (missingCount() > 0) items.push('missing');
    return items;
  });

  const filterLabelOf = (mode: ConflictFilterMode) => {
    switch (mode) {
      case 'unresolved':
        return t('group.exclusive.filter_unresolved', { n: unresolvedCount() });
      case 'missing':
        return t('group.exclusive.filter_missing', { n: missingCount() });
      default:
        return t('group.exclusive.filter_all', { n: totalCount() });
    }
  };

  const filterCollection = createMemo(() => createListCollection({
    items: filterOptions().map(mode => ({ value: mode, label: filterLabelOf(mode) })),
  }));

  // 自定义优先级列表项及实时保留数预览
  const orderedPriorityGroups = createMemo(() => {
    const map = participatingGroupMap();
    const list: { groupId: string; groupName: string; count: number }[] = [];
    for (const id of priorityOrder()) {
      const entry = map.get(id);
      if (entry) list.push(entry);
    }
    return list;
  });

  const isDefaultPriorityOrder = createMemo(() => {
    const current = priorityOrder();
    const defaults = defaultPriorityOrder();
    if (current.length !== defaults.length) return false;
    for (let i = 0; i < current.length; i++) {
      if (current[i] !== defaults[i]) return false;
    }
    return true;
  });

  const priorityRankMap = createMemo(() => {
    const map = new Map<string, number>();
    const order = priorityOrder();
    for (let i = 0; i < order.length; i++) {
      map.set(order[i], i);
    }
    return map;
  });

  const pickBestGroupByPriority = (conflict: GroupExclusiveConflict, rankMap: Map<string, number>): string | undefined => {
    let bestId: string | undefined;
    let bestRank = Number.POSITIVE_INFINITY;
    for (const grp of conflict.groups) {
      const rank = rankMap.get(grp.groupId) ?? Number.MAX_SAFE_INTEGER;
      if (rank < bestRank) {
        bestRank = rank;
        bestId = grp.groupId;
      }
    }
    return bestId ?? conflict.groups[0]?.groupId;
  };

  const priorityTargetConflicts = createMemo(() => {
    const list = filteredConflicts();
    if (!priorityOnlyPending()) return list;
    const map = decisions();
    return list.filter(conflict => map[conflict.deviceId] === undefined);
  });

  const priorityPreviewCounts = createMemo(() => {
    const counts = new Map<string, number>();
    const rankMap = priorityRankMap();
    for (const conflict of priorityTargetConflicts()) {
      const best = pickBestGroupByPriority(conflict, rankMap);
      if (best) counts.set(best, (counts.get(best) || 0) + 1);
    }
    return counts;
  });

  const movePriorityItem = (fromIndex: number, toIndex: number) => {
    if (busy()) return;
    setPriorityOrder(prev => {
      if (fromIndex < 0 || fromIndex >= prev.length || toIndex < 0 || toIndex >= prev.length || fromIndex === toIndex) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  };

  const handlePriorityDragStart = (event: DragEvent, groupId: string) => {
    if (busy()) {
      event.preventDefault();
      return;
    }
    setDraggingPriorityId(groupId);
    setDragOverPriorityId('');
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', groupId);
    }
  };

  const handlePriorityDragOver = (event: DragEvent, targetGroupId: string) => {
    const sourceId = draggingPriorityId();
    if (!sourceId || sourceId === targetGroupId) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    setDragOverPriorityId(targetGroupId);
  };

  const handlePriorityDrop = (event: DragEvent, targetGroupId: string) => {
    event.preventDefault();
    const sourceId = draggingPriorityId() || event.dataTransfer?.getData('text/plain') || '';
    setDraggingPriorityId('');
    setDragOverPriorityId('');
    if (!sourceId || sourceId === targetGroupId) return;
    const order = priorityOrder();
    const fromIdx = order.indexOf(sourceId);
    const toIdx = order.indexOf(targetGroupId);
    if (fromIdx !== -1 && toIdx !== -1) {
      movePriorityItem(fromIdx, toIdx);
    }
  };

  const handlePriorityDragEnd = () => {
    setDraggingPriorityId('');
    setDragOverPriorityId('');
  };

  const resetPriorityOrder = () => {
    if (busy()) return;
    setPriorityOrder(defaultPriorityOrder());
  };

  const applyPriorityOrder = () => {
    if (busy()) return;
    const targets = priorityTargetConflicts();
    if (!targets.length) return;
    const rankMap = priorityRankMap();
    setDecisions(prev => {
      const next = { ...prev };
      for (const conflict of targets) {
        const best = pickBestGroupByPriority(conflict, rankMap);
        if (best) next[conflict.deviceId] = best;
      }
      return next;
    });
  };

  const setDeviceDecision = (deviceId: string, keepGroupId: string) => {
    if (busy()) return;
    setDecisions(prev => ({ ...prev, [deviceId]: keepGroupId }));
  };

  const applyKeepFirstGroup = () => {
    if (busy()) return;
    setDecisions(prev => {
      const next = { ...prev };
      for (const conflict of filteredConflicts()) {
        if (conflict.groups.length > 0) {
          next[conflict.deviceId] = conflict.groups[0].groupId;
        }
      }
      return next;
    });
  };

  const applyRemoveAllGroups = () => {
    if (busy()) return;
    setDecisions(prev => {
      const next = { ...prev };
      for (const conflict of filteredConflicts()) {
        next[conflict.deviceId] = REMOVE_ALL_SENTINEL;
      }
      return next;
    });
  };

  const applyCleanMissingDevices = () => {
    if (busy()) return;
    setDecisions(prev => {
      const next = { ...prev };
      for (const conflict of conflicts()) {
        if (conflict.missing) {
          next[conflict.deviceId] = REMOVE_ALL_SENTINEL;
        }
      }
      return next;
    });
  };

  const applyResetDecisions = () => {
    if (busy()) return;
    setDecisions({});
  };

  const handleClose = () => {
    if (busy()) return;
    props.onOpenChange(false);
  };

  const backdropClose = createBackdropClose(handleClose);

  createEffect(() => {
    if (!props.open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy()) {
        event.preventDefault();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
  });

  const handleApplyAndEnable = async () => {
    if (!allResolved() || busy()) return;
    const map = decisions();
    const resolutions: GroupExclusiveResolution[] = conflicts().map(conflict => ({
      deviceId: conflict.deviceId,
      keepGroupId: map[conflict.deviceId] ?? REMOVE_ALL_SENTINEL,
    }));
    const result = await props.groupStore.resolveAndEnableGroupExclusiveDevices(resolutions);
    if (result.refreshedConflicts?.length) {
      toast.showWarning(t('group.exclusive.conflicts_refreshed'));
    } else if (!result.ok && result.error) {
      toast.showError(result.error);
    }
  };

  const decisionSummaryFor = (conflict: GroupExclusiveConflict) => {
    const choice = decisions()[conflict.deviceId];
    if (choice === undefined) {
      return { resolved: false, removedAll: false, label: t('group.exclusive.status_pending') };
    }
    if (choice === REMOVE_ALL_SENTINEL) {
      return { resolved: true, removedAll: true, label: t('group.exclusive.status_remove_all') };
    }
    const kept = conflict.groups.find(grp => grp.groupId === choice);
    return {
      resolved: true,
      removedAll: false,
      label: t('group.exclusive.status_keep_group', {
        group: kept ? formatGroupDisplayName(kept.groupId, kept.groupName) : choice,
      }),
    };
  };

  return (
    <Show when={props.open}>
      <div
        class={styles.backdrop}
        onMouseDown={backdropClose.onMouseDown}
        onMouseUp={backdropClose.onMouseUp}
      >
        <div
          class={styles.modal}
          role="dialog"
          aria-modal="true"
          onMouseDown={event => event.stopPropagation()}
        >
          <div class={styles.header}>
            <div class={styles.titleRow}>
              <h3 class={styles.title}>{t('group.exclusive.conflict_title')}</h3>
              <span
                class={styles.countPill}
                classList={{ [styles.countPillComplete]: allResolved() }}
              >
                {t('group.exclusive.progress_badge', { resolved: resolvedCount(), total: totalCount() })}
              </span>
            </div>
            <p class={styles.subtitle}>{t('group.exclusive.conflict_subtitle')}</p>
            <div class={styles.progressTrack} aria-hidden="true">
              <div
                class={styles.progressBar}
                classList={{ [styles.progressBarComplete]: allResolved() }}
                style={{ width: `${progressPercent()}%` }}
              />
            </div>
          </div>

          <div class={styles.toolbar}>
            <div class={styles.searchRow}>
              <input
                type="text"
                class={styles.searchInput}
                placeholder={t('group.exclusive.search_placeholder')}
                value={searchQuery()}
                onInput={event => setSearchQuery(event.currentTarget.value)}
                disabled={busy()}
              />
              <Select.Root
                collection={filterCollection()}
                value={[filterMode()]}
                onValueChange={event => {
                  const next = (event.value?.[0] as ConflictFilterMode) || 'all';
                  setFilterMode(next);
                }}
                disabled={busy()}
              >
                <Select.Control>
                  <Select.Trigger class={`cbx-select ${styles.filterSelect}`}>
                    <span>{filterLabelOf(filterMode())}</span>
                    <span class="dropdown-arrow">▼</span>
                  </Select.Trigger>
                </Select.Control>
                <Portal>
                  <Select.Positioner style={{ 'z-index': 10300, width: 'var(--reference-width)' }}>
                    <Select.Content class="cbx-panel" style={{ width: 'var(--reference-width)' }}>
                      <Select.ItemGroup>
                        <For each={filterOptions()}>{mode => (
                          <Select.Item
                            item={{ value: mode, label: filterLabelOf(mode) }}
                            class="cbx-item"
                          >
                            <div class="cbx-item-content">
                              <Select.ItemIndicator>✓</Select.ItemIndicator>
                              <Select.ItemText>{filterLabelOf(mode)}</Select.ItemText>
                            </div>
                          </Select.Item>
                        )}</For>
                      </Select.ItemGroup>
                    </Select.Content>
                  </Select.Positioner>
                </Portal>
              </Select.Root>
            </div>

            <div class={styles.batchRow}>
              <span class={styles.batchLabel}>{t('group.exclusive.quick_actions')}</span>
              <button
                type="button"
                class={styles.batchButton}
                onClick={applyKeepFirstGroup}
                disabled={busy() || filteredConflicts().length === 0}
              >
                {t('group.exclusive.action_keep_first')}
              </button>
              <Show when={participatingGroups().length > 1}>
                <button
                  type="button"
                  class={`${styles.batchButton} ${styles.priorityTrigger}`}
                  classList={{ [styles.priorityTriggerActive]: priorityPanelOpen() }}
                  aria-expanded={priorityPanelOpen()}
                  onClick={() => setPriorityPanelOpen(prev => !prev)}
                  disabled={busy()}
                >
                  <span>{t('group.exclusive.action_priority_order')}</span>
                  <span class={styles.priorityCaret} aria-hidden="true">
                    {priorityPanelOpen() ? '▴' : '▾'}
                  </span>
                </button>
              </Show>
              <button
                type="button"
                class={styles.batchButton}
                onClick={applyRemoveAllGroups}
                disabled={busy() || filteredConflicts().length === 0}
              >
                {t('group.exclusive.action_remove_all')}
              </button>
              <Show when={missingCount() > 0}>
                <button
                  type="button"
                  class={styles.batchButton}
                  onClick={applyCleanMissingDevices}
                  disabled={busy()}
                >
                  {t('group.exclusive.action_clean_missing', { n: missingCount() })}
                </button>
              </Show>
              <button
                type="button"
                class={styles.batchButton}
                onClick={applyResetDecisions}
                disabled={busy() || resolvedCount() === 0}
              >
                {t('group.exclusive.action_reset')}
              </button>
            </div>

            <Show when={priorityPanelOpen() && orderedPriorityGroups().length > 1}>
              <div class={styles.priorityPanel}>
                <div class={styles.priorityHead}>
                  <span class={styles.priorityHint}>
                    {t('group.exclusive.priority_hint')}
                  </span>
                  <button
                    type="button"
                    class={styles.priorityResetButton}
                    onClick={resetPriorityOrder}
                    disabled={busy() || isDefaultPriorityOrder()}
                  >
                    {t('group.exclusive.priority_reset_order')}
                  </button>
                </div>

                <div class={styles.priorityList} role="list">
                  <For each={orderedPriorityGroups()}>{(grp, index) => {
                    const previewCount = () => priorityPreviewCounts().get(grp.groupId) || 0;
                    const isFirst = () => index() === 0;
                    const isLast = () => index() === orderedPriorityGroups().length - 1;
                    return (
                      <div
                        class={styles.priorityItem}
                        role="listitem"
                        classList={{
                          [styles.priorityItemDragging]: draggingPriorityId() === grp.groupId,
                          [styles.priorityItemDragOver]: dragOverPriorityId() === grp.groupId,
                        }}
                        draggable={!busy()}
                        onDragStart={event => handlePriorityDragStart(event as DragEvent, grp.groupId)}
                        onDragOver={event => handlePriorityDragOver(event as DragEvent, grp.groupId)}
                        onDragLeave={() => {
                          if (dragOverPriorityId() === grp.groupId) setDragOverPriorityId('');
                        }}
                        onDrop={event => handlePriorityDrop(event as DragEvent, grp.groupId)}
                        onDragEnd={handlePriorityDragEnd}
                      >
                        <span
                          class={styles.priorityRank}
                          classList={{ [styles.priorityRankTop]: isFirst() }}
                        >
                          {index() + 1}
                        </span>
                        <span class={styles.priorityGrip} aria-hidden="true">⋮⋮</span>
                        <span class={styles.priorityName}>
                          {formatGroupDisplayName(grp.groupId, grp.groupName)}
                        </span>
                        <span
                          class={styles.priorityPreview}
                          classList={{ [styles.priorityPreviewActive]: previewCount() > 0 }}
                        >
                          {t('group.exclusive.priority_preview_keep', { n: previewCount() })}
                        </span>
                        <div class={styles.priorityControls}>
                          <button
                            type="button"
                            class={styles.priorityCtrlButton}
                            title={t('group.exclusive.priority_move_top')}
                            aria-label={t('group.exclusive.priority_move_top')}
                            disabled={busy() || isFirst()}
                            onClick={() => movePriorityItem(index(), 0)}
                          >
                            ⤒
                          </button>
                          <button
                            type="button"
                            class={styles.priorityCtrlButton}
                            title={t('group.exclusive.priority_move_up')}
                            aria-label={t('group.exclusive.priority_move_up')}
                            disabled={busy() || isFirst()}
                            onClick={() => movePriorityItem(index(), index() - 1)}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            class={styles.priorityCtrlButton}
                            title={t('group.exclusive.priority_move_down')}
                            aria-label={t('group.exclusive.priority_move_down')}
                            disabled={busy() || isLast()}
                            onClick={() => movePriorityItem(index(), index() + 1)}
                          >
                            ↓
                          </button>
                        </div>
                      </div>
                    );
                  }}</For>
                </div>

                <div class={styles.priorityFooter}>
                  <label class={styles.priorityOnlyPending}>
                    <input
                      type="checkbox"
                      class="themed-checkbox"
                      checked={priorityOnlyPending()}
                      onChange={event => setPriorityOnlyPending(event.currentTarget.checked)}
                      disabled={busy()}
                    />
                    <span>{t('group.exclusive.priority_only_pending')}</span>
                  </label>
                  <button
                    type="button"
                    class={styles.priorityApplyButton}
                    onClick={applyPriorityOrder}
                    disabled={busy() || priorityTargetConflicts().length === 0}
                  >
                    {t('group.exclusive.priority_apply', { n: priorityTargetConflicts().length })}
                  </button>
                </div>
              </div>
            </Show>
          </div>

          <div class={styles.list}>
            <Show
              when={filteredConflicts().length > 0}
              fallback={
                <div class={styles.empty}>
                  {t('group.exclusive.filter_empty')}
                </div>
              }
            >
              <For each={filteredConflicts()}>{conflict => {
                const choice = () => decisions()[conflict.deviceId];
                const summary = () => decisionSummaryFor(conflict);
                const primaryLabel = () => conflict.deviceName?.trim() || conflict.deviceId;
                const secondaryLabel = () => {
                  if (conflict.missing) return conflict.deviceId;
                  const endpoint = conflict.ip ? (conflict.port ? `${conflict.ip}:${conflict.port}` : conflict.ip) : '';
                  if (endpoint && conflict.deviceName?.trim()) return `${endpoint} · ${conflict.deviceId}`;
                  return endpoint || conflict.deviceId;
                };
                return (
                  <div
                    class={styles.item}
                    classList={{
                      [styles.itemResolved]: summary().resolved && !summary().removedAll,
                      [styles.itemRemovedAll]: summary().removedAll,
                    }}
                  >
                    <div class={styles.itemHead}>
                      <div class={styles.itemIdentity}>
                        <div class={styles.itemNameRow}>
                          <span class={styles.itemName}>{primaryLabel()}</span>
                          <Show when={conflict.missing}>
                            <span class={styles.missingTag}>{t('group.exclusive.missing_device_tag')}</span>
                          </Show>
                        </div>
                        <Show when={secondaryLabel() !== primaryLabel() || conflict.missing}>
                          <div class={styles.itemMeta}>{secondaryLabel()}</div>
                        </Show>
                      </div>
                      <span
                        class={styles.itemStatus}
                        classList={{
                          [styles.itemStatusResolved]: summary().resolved && !summary().removedAll,
                          [styles.itemStatusRemovedAll]: summary().removedAll,
                        }}
                      >
                        {summary().label}
                      </span>
                    </div>

                    <div class={styles.chips} role="radiogroup" aria-label={primaryLabel()}>
                      <For each={conflict.groups}>{grp => {
                        const isSelected = () => choice() === grp.groupId;
                        const isWillRemove = () => choice() !== undefined && choice() !== grp.groupId;
                        return (
                          <button
                            type="button"
                            role="radio"
                            aria-checked={isSelected()}
                            class={styles.chip}
                            classList={{
                              [styles.chipSelected]: isSelected(),
                              [styles.chipWillRemove]: isWillRemove(),
                            }}
                            disabled={busy()}
                            onClick={() => setDeviceDecision(conflict.deviceId, grp.groupId)}
                          >
                            <span class={styles.chipIndicator} aria-hidden="true">
                              {isSelected() ? '✓' : ''}
                            </span>
                            <span class={styles.chipLabel}>{formatGroupDisplayName(grp.groupId, grp.groupName)}</span>
                          </button>
                        );
                      }}</For>

                      <button
                        type="button"
                        role="radio"
                        aria-checked={choice() === REMOVE_ALL_SENTINEL}
                        class={`${styles.chip} ${styles.chipRemoveAll}`}
                        classList={{ [styles.chipRemoveAllSelected]: choice() === REMOVE_ALL_SENTINEL }}
                        disabled={busy()}
                        onClick={() => setDeviceDecision(conflict.deviceId, REMOVE_ALL_SENTINEL)}
                      >
                        <span class={styles.chipIndicator} aria-hidden="true">
                          {choice() === REMOVE_ALL_SENTINEL ? '✕' : ''}
                        </span>
                        <span class={styles.chipLabel}>{t('group.exclusive.option_remove_all')}</span>
                      </button>
                    </div>
                  </div>
                );
              }}</For>
            </Show>
          </div>

          <div class={styles.footer}>
            <div class={styles.footerHint}>
              {allResolved()
                ? t('group.exclusive.footer_ready', { removals: totalRemovalCount() })
                : t('group.exclusive.footer_remaining', { remaining: unresolvedCount() })}
            </div>
            <div class={styles.footerActions}>
              <button
                type="button"
                class={styles.cancelButton}
                onClick={handleClose}
                disabled={busy()}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                class={styles.submitButton}
                onClick={handleApplyAndEnable}
                disabled={!allResolved() || busy()}
              >
                {busy() ? t('group.exclusive.applying') : t('group.exclusive.apply_and_enable')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Show>
  );
}
