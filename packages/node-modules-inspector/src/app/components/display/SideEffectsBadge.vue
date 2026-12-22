<script setup lang="ts">
import type { PackageNode } from 'node-modules-tools'
import { computed } from 'vue'
import { Tooltip as VTooltip } from 'vue-afloat'
import { settings } from '../../state/settings'

const props = defineProps<{
  pkg: PackageNode
  badge?: boolean
  force?: boolean
  class?: string
}>()

const sideEffects = computed(() => props.pkg.resolved?.sideEffects)

const state = computed<'free' | 'partial' | 'declared' | 'undeclared'>(() => {
  if (sideEffects.value === false)
    return 'free'
  if (Array.isArray(sideEffects.value))
    return sideEffects.value.length > 0 ? 'partial' : 'free'
  if (sideEffects.value === true)
    return 'declared'
  return 'undeclared'
})

const patterns = computed(() =>
  state.value === 'partial' && Array.isArray(sideEffects.value)
    ? sideEffects.value
    : undefined,
)

const isShown = computed(() => {
  if (props.force)
    return true
  const mode = settings.value.showSideEffectsBadge
  if (mode === 'all')
    return true
  if (mode === 'free')
    return state.value === 'free' || state.value === 'partial'
  if (mode === 'present')
    return state.value !== 'free'
  return false
})

const meta = computed(() => {
  switch (state.value) {
    case 'free':
      return {
        icon: 'i-ph:tree-duotone',
        iconClass: 'text-green-600 dark:text-green-400',
        badgeClass: 'badge-color-green',
        label: 'No side effects',
        description: 'Declared sideEffects: false (safe to tree-shake)',
      }
    case 'partial': {
      const list = patterns.value ?? []
      return {
        icon: 'i-ph:files-duotone',
        iconClass: 'text-teal-600 dark:text-teal-400',
        badgeClass: 'badge-color-teal',
        label: `Side effects (${list.length})`,
        description: `Side effects in ${list.length} file pattern${list.length === 1 ? '' : 's'} (other files are tree-shakeable)`,
      }
    }
    case 'declared':
      return {
        icon: 'i-ph:warning-circle-duotone',
        iconClass: 'text-orange-600 dark:text-orange-400',
        badgeClass: 'badge-color-orange',
        label: 'Side effects',
        description: 'Declared sideEffects: true (may not be tree-shakeable)',
      }
    default:
      return {
        icon: 'i-ph:warning-circle-duotone',
        iconClass: 'text-amber-600 dark:text-amber-400',
        badgeClass: 'badge-color-gray border-dashed',
        label: 'Side effects (assumed)',
        description: 'No sideEffects field in package.json (bundlers assume side effects by default)',
      }
  }
})

const inlineTooltip = computed(() => {
  const list = patterns.value
  if (!list?.length)
    return meta.value.description
  const preview = list.length <= 3
    ? list.join(', ')
    : `${list.slice(0, 3).join(', ')} (+${list.length - 3} more)`
  return `${meta.value.description}: ${preview}`
})
</script>

<template>
  <template v-if="isShown">
    <VTooltip v-if="badge" inline-flex>
      <div
        :class="[props.class, meta.badgeClass]"
        px2 rounded text-sm select-none flex="~ items-center gap-1"
      >
        <span :class="meta.icon" />
        <span>{{ meta.label }}</span>
      </div>
      <template #popper>
        <div text-sm max-w-80>
          <div>{{ meta.description }}</div>
          <ul
            v-if="patterns?.length"
            mt1.5 pt1.5 border="t base" font-mono text-xs flex="~ col gap-0.5" max-h-48 of-y-auto
          >
            <li v-for="pattern of patterns" :key="pattern">
              {{ pattern }}
            </li>
          </ul>
        </div>
      </template>
    </VTooltip>
    <span
      v-else
      v-tooltip="inlineTooltip"
      :class="[props.class, meta.icon, meta.iconClass]"
      h-1.1em inline-flex align-middle
    />
  </template>
</template>
