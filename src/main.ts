import './style.css';
import { browserEnv, detectCapabilities, missingRequired } from './platform/capabilities';

function renderCapabilities(): void {
  const list = document.querySelector<HTMLUListElement>('#capabilities');
  const verdict = document.querySelector<HTMLParagraphElement>('#verdict');
  if (!list || !verdict) return;

  const caps = detectCapabilities(browserEnv());
  for (const cap of caps) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = cap.label;
    const state = document.createElement('span');
    if (cap.available) {
      state.textContent = 'Yes';
      state.className = 'ok';
    } else if (cap.required) {
      state.textContent = 'Missing (required)';
      state.className = 'missing';
    } else {
      state.textContent = 'Not available';
      state.className = 'optional';
    }
    li.append(name, state);
    list.append(li);
  }

  const missing = missingRequired(caps);
  verdict.textContent =
    missing.length === 0
      ? 'This browser has everything CameraCable needs.'
      : `CameraCable can't run here: missing ${missing.map((c) => c.label).join(', ')}.`;
}

renderCapabilities();
