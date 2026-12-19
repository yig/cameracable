import './style.css';
import { App } from './app/app';
import { byId } from './app/dom';
import { registerServiceWorker, setupInstallButton } from './pwa/install';
import { setupHelpPopovers } from './ui/help';
import {
  browserEnv,
  detectCapabilities,
  missingRequired,
  type Capability,
} from './platform/capabilities';

function showUnsupported(caps: Capability[]): void {
  const list = byId<HTMLUListElement>('capabilities');
  for (const cap of caps.filter((c) => c.required)) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = cap.label;
    const state = document.createElement('span');
    state.textContent = cap.available ? 'Yes' : 'Missing';
    state.className = cap.available ? 'ok' : 'missing';
    li.append(name, state);
    list.append(li);
  }
  byId('unsupported').hidden = false;
  byId('stage').hidden = true;
  byId('start').hidden = true;
}

registerServiceWorker();
setupInstallButton(byId<HTMLButtonElement>('install'));
setupHelpPopovers();

const caps = detectCapabilities(browserEnv());
if (missingRequired(caps).length > 0) {
  showUnsupported(caps);
} else {
  new App();
}
