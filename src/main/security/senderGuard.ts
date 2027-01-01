import type { IpcMainEvent, IpcMainInvokeEvent, WebContents, WebFrameMain } from 'electron'

/** Validate that an IPC message came from our own window's top-level frame and a trusted origin. */
export function assertTrustedSender(
  event: IpcMainEvent | IpcMainInvokeEvent | { sender: WebContents; senderFrame: WebFrameMain | null },
  owner: WebContents
): void {
  if (event.sender.id !== owner.id || event.senderFrame !== owner.mainFrame) {
    throw new Error('Blocked untrusted IPC sender')
  }
  const url = event.senderFrame.url
  if (!url.startsWith('file://') && !url.startsWith('http://localhost:')) {
    throw new Error('Blocked IPC sender origin')
  }
}