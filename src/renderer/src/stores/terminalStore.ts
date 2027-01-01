import { create } from 'zustand'

interface TerminalState {
  open: boolean
  height: number
  openDrawer(): void
  closeDrawer(): void
  toggle(): void
  setHeight(height: number): void
}

export const useTerminalStore = create<TerminalState>((set) => ({
  open: false,
  height: 264,
  openDrawer: () => set({ open: true }),
  closeDrawer: () => set({ open: false }),
  toggle: () => set((state) => ({ open: !state.open })),
  setHeight: (height) => set({ height: Math.max(140, Math.min(560, Math.round(height))) })
}))