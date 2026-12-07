import { Component, createSignal, createMemo, For, Show, createEffect } from 'solid-js';
import { Select, createListCollection } from '@ark-ui/solid';
import { Portal } from 'solid-js/web';
import type { GroupInfo } from '../types';
import { createBackdropClose } from '../hooks/useBackdropClose';
import { useI18n } from '../i18n';
import styles from './AddToGroupModal.module.css';

interface AddToGroupModalProps {
  open: boolean;
  onClose: () => void;
  groups: GroupInfo[];
  selectedDeviceCount: number;
  selectedDeviceIds?: string[];
  groupExclusiveDevices?: boolean;
  onAddToGroup: (groupId: string, options?: { moveFromOtherGroups?: boolean }) => Promise<boolean>;
}

const AddToGroupModal: Component<AddToGroupModalProps> = (props) => {
  const { t } = useI18n();
  const [selectedGroupId, setSelectedGroupId] = createSignal('');
  const [moveFromOtherGroups, setMoveFromOtherGroups] = createSignal(false);
  const [isSubmitting, setIsSubmitting] = createSignal(false);
  const backdropClose = createBackdropClose(() => props.onClose());
  const exclusiveEnabled = () => !!props.groupExclusiveDevices;

  const conflictDeviceCount = createMemo(() => {
    if (!exclusiveEnabled()) return 0;
    const targetId = selectedGroupId();
    const selectedIds = new Set(props.selectedDeviceIds || []);
    if (!selectedIds.size) return 0;
    const occupiedInOther = new Set<string>();
    for (const group of props.groups) {
      if (group.id === targetId) continue;
      for (const devId of group.deviceIds || []) {
        if (devId && selectedIds.has(devId)) {
          occupiedInOther.add(devId);
        }
      }
    }
    return occupiedInOther.size;
  });

  // Create collection for Select component
  const groupCollection = createMemo(() => 
    createListCollection({
      items: props.groups.map(g => ({
        value: g.id,
        label: `${g.name} (${t('group.device_count', { count: g.deviceIds?.length || 0 })})`
      }))
    })
  );

  // Get selected group label for display
  const selectedGroupLabel = createMemo(() => {
    const group = props.groups.find(g => g.id === selectedGroupId());
    if (group) {
      return `${group.name} (${t('group.device_count', { count: group.deviceIds?.length || 0 })})`;
    }
    return t('group.select_placeholder');
  });

  // Keep selected group valid when modal opens; reset move flag on close or target disappearance
  createEffect(() => {
    if (!props.open) {
      setMoveFromOtherGroups(false);
      setIsSubmitting(false);
      return;
    }
    const list = props.groups;
    const current = selectedGroupId();
    if (!list.some(group => group.id === current)) {
      // 原目标消失时会自动改选其它分组，移动设备需要重新勾选。
      setMoveFromOtherGroups(false);
      setSelectedGroupId(list[0]?.id ?? '');
    }
  });

  const handleSubmit = async () => {
    const groupId = selectedGroupId();
    if (!groupId || isSubmitting()) return;

    setIsSubmitting(true);
    const success = await props.onAddToGroup(groupId, {
      moveFromOtherGroups: exclusiveEnabled() && moveFromOtherGroups(),
    });
    setIsSubmitting(false);

    if (success) {
      props.onClose();
    }
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      props.onClose();
    }
  };

  return (
    <Show when={props.open}>
      <div class={styles.backdrop} onMouseDown={backdropClose.onMouseDown} onMouseUp={backdropClose.onMouseUp}>
        <div class={styles.modal} onMouseDown={(e) => e.stopPropagation()} onKeyDown={handleKeyDown}>
          <h3 class={styles.title}>{t('group.add_to_group')}</h3>
          
          <Show when={props.groups.length === 0}>
            <p class={styles.emptyMessage}>{t('group.empty')}</p>
          </Show>

          <Show when={props.groups.length > 0}>
            <div class={styles.info}>
              {t('group.selected_devices', { count: props.selectedDeviceCount })}
            </div>
            
            <div class={styles.groupSelect}>
              <label class={styles.selectLabel}>{t('group.select_label')}</label>
              <Select.Root
                collection={groupCollection()}
                value={selectedGroupId() ? [selectedGroupId()] : []}
                onValueChange={(e) => {
                  const next = e.value[0] ?? '';
                  setSelectedGroupId(next);
                }}
                disabled={isSubmitting()}
              >
                <Select.Control>
                  <Select.Trigger class="cbx-select" style={{ width: '100%' }}>
                    <span>{selectedGroupLabel()}</span>
                    <span class="dropdown-arrow">▼</span>
                  </Select.Trigger>
                </Select.Control>
                <Portal>
                  <Select.Positioner style={{ 'z-index': 10200, width: 'var(--reference-width)' }}>
                    <Select.Content class="cbx-panel" style={{ width: 'var(--reference-width)' }}>
                      <Select.ItemGroup>
                        <For each={props.groups}>{(group) => (
                          <Select.Item 
                            item={{ value: group.id, label: `${group.name} (${t('group.device_count', { count: group.deviceIds?.length || 0 })})` }}
                            class="cbx-item"
                          >
                            <div class="cbx-item-content">
                              <Select.ItemIndicator>✓</Select.ItemIndicator>
                              <Select.ItemText>{group.name} ({t('group.device_count', { count: group.deviceIds?.length || 0 })})</Select.ItemText>
                            </div>
                          </Select.Item>
                        )}</For>
                      </Select.ItemGroup>
                    </Select.Content>
                  </Select.Positioner>
                </Portal>
              </Select.Root>
            </div>

            <Show when={exclusiveEnabled()}>
              <div class={styles.exclusiveSection}>
                <label class={styles.moveOption}>
                  <input
                    type="checkbox"
                    class="themed-checkbox"
                    checked={moveFromOtherGroups()}
                    disabled={isSubmitting()}
                    onChange={(e) => setMoveFromOtherGroups(e.currentTarget.checked)}
                  />
                  <span>{t('group.exclusive.move_from_other_groups')}</span>
                </label>
                <Show when={conflictDeviceCount() > 0}>
                  <div class={styles.exclusiveHint}>
                    {moveFromOtherGroups()
                      ? t('group.exclusive.move_hint', { n: conflictDeviceCount() })
                      : t('group.exclusive.skip_hint', { n: conflictDeviceCount() })}
                  </div>
                </Show>
              </div>
            </Show>
          </Show>

          <div class={styles.actions}>
            <button 
              type="button" 
              class={styles.cancelButton}
              onClick={props.onClose}
              disabled={isSubmitting()}
            >
              {t('common.cancel')}
            </button>
            <Show when={props.groups.length > 0}>
              <button 
                type="button"
                class={styles.submitButton}
                onClick={handleSubmit}
                disabled={!selectedGroupId() || isSubmitting()}
              >
                {isSubmitting() ? t('common.adding') : t('common.add')}
              </button>
            </Show>
          </div>
        </div>
      </div>
    </Show>
  );
};

export default AddToGroupModal;
