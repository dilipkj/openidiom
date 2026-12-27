/**
 * The one-time microphone page. A side panel cannot show Chrome's permission prompt, so this tab asks
 * for it once for the whole extension, then lets go of the microphone at once.
 */
import { byId } from '../shared/dom';

function show(text: string, kind: 'ok' | 'warn'): void {
  const out = byId('result');
  out.textContent = text;
  out.className = `note ${kind}`;
}

async function current(): Promise<PermissionState | 'unknown'> {
  try {
    return (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state;
  } catch {
    return 'unknown';
  }
}

byId('allow').addEventListener('click', () => {
  void (async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
      show('Done. The microphone is ready. Close this tab and hold the talk button in the side panel.', 'ok');
      byId('close').focus();
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError') {
        show('Chrome blocked the microphone. To allow it, click the icon at the right of the address bar, or open Chrome settings, then Privacy and security, then Site settings, then Microphone.', 'warn');
      } else if (name === 'NotFoundError') {
        show('No microphone was found. Plug one in and try again.', 'warn');
      } else {
        show('The microphone could not be opened. Try again, or type your questions instead.', 'warn');
      }
    }
  })();
});

byId('close').addEventListener('click', () => window.close());

void current().then((state) => {
  if (state === 'granted') show('The microphone is already allowed. You can close this tab.', 'ok');
});
