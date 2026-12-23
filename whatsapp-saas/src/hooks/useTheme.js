import { useSyncExternalStore } from 'react'
import { getReduceMotion, getTheme, isLight, setReduceMotion, setTheme, subscribeTheme } from '../lib/theme.js'

export const useTheme = () => [useSyncExternalStore(subscribeTheme, getTheme), setTheme]
export const useIsLight = () => useSyncExternalStore(subscribeTheme, isLight)
export const useReduceMotion = () => [useSyncExternalStore(subscribeTheme, getReduceMotion), setReduceMotion]
